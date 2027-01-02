import { App, Stack } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { expect, test } from "vite-plus/test";
import { monitorJobs } from "./job-monitoring";

const stack = new Stack(new App(), "Jobs");
monitorJobs(stack, {
  midnightArn: "midnight",
  simulatorArn: "simulator",
  dispatcherName: "dispatcher",
  failureRuleName: "forwarding-rule",
  jobQueueName: "job-failures",
  deliveryQueueName: "delivery-failures",
});
const template = Template.fromStack(stack);
const alarms = template.findResources("AWS::CloudWatch::Alarm");

test("monitoring only observes metrics and never invokes or replays work", () => {
  expect(Object.keys(alarms)).toHaveLength(10);
  expect(Object.values(template.toJSON().Resources).map((r) => r.Type)).toEqual(
    Array(10).fill("AWS::CloudWatch::Alarm"),
  );
  for (const { Properties: alarm } of Object.values(alarms)) {
    expect(alarm.EvaluationPeriods).toBe(1);
    expect(alarm.Threshold).toBe(1);
    expect(alarm.AlarmActions).toBeUndefined();
  }
});

test.each([
  [
    "MidnightStartMissing",
    "ExecutionsStarted",
    "AWS/States",
    "StateMachineArn",
    "midnight",
    86_400,
    "-03:15",
  ],
  [
    "MidnightSuccessMissing",
    "ExecutionsSucceeded",
    "AWS/States",
    "StateMachineArn",
    "midnight",
    86_400,
    "-05:15",
  ],
  [
    "MatchDispatchMissing",
    "Invocations",
    "AWS/Lambda",
    "FunctionName",
    "dispatcher",
    3600,
    "-00:15",
  ],
])(
  "%s rejects missing or zero activity in the last closed period",
  (id, name, ns, dimension, value, period, offset) => {
    expect(alarms[id].Properties).toMatchObject({
      Namespace: ns,
      MetricName: name,
      Dimensions: [{ Name: dimension, Value: value }],
      Statistic: "Sum",
      Period: period,
      EvaluationWindow: { WallClockWindow: { Timezone: offset } },
      TreatMissingData: "breaching",
      ComparisonOperator: "LessThanThreshold",
    });
  },
);

const statuses = ["ExecutionsFailed", "ExecutionsTimedOut", "ExecutionsAborted"];
test.each([
  ["MidnightWorkflowFailure", "AWS/States", "StateMachineArn", "midnight", statuses],
  ["MatchWorkflowFailure", "AWS/States", "StateMachineArn", "simulator", statuses],
  [
    "MatchDispatcherFailure",
    "AWS/Lambda",
    "FunctionName",
    "dispatcher",
    ["Errors", "Throttles", "AsyncEventsDropped"],
  ],
  [
    "FailureNotificationDelivery",
    "AWS/Events",
    "RuleName",
    "forwarding-rule",
    ["FailedInvocations", "InvocationsSentToDlq", "InvocationsFailedToBeSentToDlq"],
  ],
])(
  "%s catches each failure independently of queued messages",
  (id, ns, dimension, value, names) => {
    const alarm = alarms[id].Properties;
    expect(alarm).toMatchObject({
      TreatMissingData: "notBreaching",
      ComparisonOperator: "GreaterThanOrEqualToThreshold",
    });
    expect(alarm.Period).toBeUndefined();
    expect(alarm.Statistic).toBeUndefined();
    expect(alarm.Metrics.filter((q) => q.ReturnData)).toEqual([
      expect.objectContaining({ Expression: "SUM(METRICS())" }),
    ]);
    expect(alarm.Metrics.filter((q) => !q.ReturnData).map((q) => q.MetricStat)).toEqual(
      names.map((MetricName) => ({
        Metric: { Namespace: ns, Dimensions: [{ Name: dimension, Value: value }], MetricName },
        Stat: "Sum",
        Period: 300,
      })),
    );
  },
);

test.each([
  ["JobFailureBacklog", "job-failures", "ApproximateNumberOfMessagesVisible", "Maximum"],
  ["DeliveryFailureBacklog", "delivery-failures", "ApproximateNumberOfMessagesVisible", "Maximum"],
  ["NewJobFailureMessage", "job-failures", "NumberOfMessagesSent", "Sum"],
])("%s separates new sends from existing backlog", (id, value, name, stat) => {
  expect(alarms[id].Properties).toMatchObject({
    Namespace: "AWS/SQS",
    MetricName: name,
    Dimensions: [{ Name: "QueueName", Value: value }],
    Statistic: stat,
    Period: 300,
    TreatMissingData: "notBreaching",
    ComparisonOperator: "GreaterThanOrEqualToThreshold",
  });
});
