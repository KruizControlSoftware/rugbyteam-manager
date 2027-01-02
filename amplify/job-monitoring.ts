import type { Stack } from "aws-cdk-lib";
import type { CfnAlarmProps } from "aws-cdk-lib/aws-cloudwatch";
import { Duration } from "aws-cdk-lib";
import { CfnAlarm } from "aws-cdk-lib/aws-cloudwatch";

// Keep the monitoring deadlines in step with the scheduler and workflow.
export const deliveryLimit = Duration.hours(3);
export const rolloverLimit = Duration.hours(2);
const reportingGrace = Duration.minutes(15);

interface JobResources {
  midnightArn: string;
  simulatorArn: string;
  dispatcherName: string;
  failureRuleName: string;
  jobQueueName: string;
  deliveryQueueName: string;
}

function metric(namespace: string, name: string, value: string) {
  return { namespace, dimensions: [{ name, value }] };
}

function deadlineOffset(budgetMinutes: number) {
  const minutes = budgetMinutes + reportingGrace.toMinutes();
  // Local midnight at UTC-05:15 is 05:15 GMT, including in summer.
  return (
    "-" + [Math.floor(minutes / 60), minutes % 60].map((n) => String(n).padStart(2, "0")).join(":")
  );
}

export function monitorJobs(stack: Stack, jobs: JobResources) {
  const midnight = metric("AWS/States", "StateMachineArn", jobs.midnightArn);
  const simulator = metric("AWS/States", "StateMachineArn", jobs.simulatorArn);
  const dispatcher = metric("AWS/Lambda", "FunctionName", jobs.dispatcherName);
  const forwarding = metric("AWS/Events", "RuleName", jobs.failureRuleName);
  const jobQueue = metric("AWS/SQS", "QueueName", jobs.jobQueueName);
  const deliveryQueue = metric("AWS/SQS", "QueueName", jobs.deliveryQueueName);

  function alarm(id: string, description: string, props: Partial<CfnAlarmProps>) {
    new CfnAlarm(stack, id, {
      alarmDescription: description,
      evaluationPeriods: 1,
      threshold: 1,
      comparisonOperator: "GreaterThanOrEqualToThreshold",
      treatMissingData: "notBreaching",
      ...props,
    });
  }

  // Independent of EventBridge delivery and any old messages still in SQS.
  function failures(
    id: string,
    description: string,
    source: ReturnType<typeof metric>,
    names: Array<string>,
  ) {
    alarm(id, description, {
      metrics: [
        ...names.map((metricName, index) => ({
          id: "m" + index,
          metricStat: { metric: { ...source, metricName }, stat: "Sum", period: 300 },
          returnData: false,
        })),
        { id: "failures", expression: "SUM(METRICS())", returnData: true },
      ],
    });
  }

  const terminalFailures = ["ExecutionsFailed", "ExecutionsTimedOut", "ExecutionsAborted"];
  failures(
    "MidnightWorkflowFailure",
    "Check the failed midnight execution and its retries.",
    midnight,
    terminalFailures,
  );
  failures(
    "MatchWorkflowFailure",
    "Check the failed match execution and any saved result.",
    simulator,
    terminalFailures,
  );
  failures(
    "MatchDispatcherFailure",
    "Check hourly dispatch errors, throttling and dropped events.",
    dispatcher,
    ["Errors", "Throttles", "AsyncEventsDropped"],
  );
  failures(
    "FailureNotificationDelivery",
    "Check EventBridge target delivery, the dead-letter queue and queue policies.",
    forwarding,
    ["FailedInvocations", "InvocationsSentToDlq", "InvocationsFailedToBeSentToDlq"],
  );

  // A new send must be observable even while the depth alarm is already red.
  alarm(
    "NewJobFailureMessage",
    "New failure notice. Check Scheduler delivery and both workflows.",
    {
      ...jobQueue,
      metricName: "NumberOfMessagesSent",
      period: 300,
      statistic: "Sum",
    },
  );
  for (const [id, source] of [
    ["Job", jobQueue],
    ["Delivery", deliveryQueue],
  ] as const) {
    alarm(
      id + "FailureBacklog",
      "Check the " + id.toLowerCase() + " failure queue. Do not replay automatically.",
      {
        ...source,
        metricName: "ApproximateNumberOfMessagesVisible",
        period: 300,
        statistic: "Maximum",
      },
    );
  }

  // Wall clock windows use only the last *completed* interval. A sliding
  // window can silently substitute an older success for a missing period.
  function heartbeat(
    id: string,
    description: string,
    source: ReturnType<typeof metric>,
    metricName: string,
    period: Duration,
    budgetMinutes: number,
  ) {
    alarm(id, description, {
      ...source,
      metricName,
      statistic: "Sum",
      period: period.toSeconds(),
      evaluationWindow: { wallClockWindow: { timezone: deadlineOffset(budgetMinutes) } },
      comparisonOperator: "LessThanThreshold",
      treatMissingData: "breaching",
    });
  }
  heartbeat(
    "MidnightStartMissing",
    "No midnight start recorded. Check Scheduler and its failure queue.",
    midnight,
    "ExecutionsStarted",
    Duration.days(1),
    deliveryLimit.toMinutes(),
  );
  heartbeat(
    "MidnightSuccessMissing",
    "No midnight success recorded. Verify the scheduled UTC date in execution history.",
    midnight,
    "ExecutionsSucceeded",
    Duration.days(1),
    deliveryLimit.toMinutes() + rolloverLimit.toMinutes(),
  );
  heartbeat(
    "MatchDispatchMissing",
    "No hourly dispatcher invocation recorded. Check its schedule and Lambda metrics.",
    dispatcher,
    "Invocations",
    Duration.hours(1),
    0,
  );
}
