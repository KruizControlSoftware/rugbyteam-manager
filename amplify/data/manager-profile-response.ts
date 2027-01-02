import type { CfnResolver } from "aws-cdk-lib/aws-appsync";

// Amplify authorises the original owner in the getManagerProfile pipeline.
// The generated ManagerProfile.owner field then returns only the last segment.
// Validate the raw row here and expose the verified subject to the browser.
// Keep IAM worker reads and a genuinely missing profile unchanged.
export const managerProfileResponse = `#if($util.authType() == "User Pool Authorization")
  #set($subject = $ctx.identity.sub)
  #if($util.isNullOrBlank($subject) || $subject.contains("::") || $ctx.args.id != $subject)
    $util.unauthorized()
  #end
  #if(!$util.isNull($ctx.prev.result))
    #set($profile = $ctx.prev.result)
    #if($profile.id != $subject || !$util.isString($profile.owner))
      $util.unauthorized()
    #end
    #if($profile.owner != $subject)
      #set($prefix = "\${subject}::")
      #if(!$profile.owner.startsWith($prefix))
        $util.unauthorized()
      #end
      #set($username = $profile.owner.substring($prefix.length()))
      #if($util.isNullOrBlank($username) || $username.contains("::"))
        $util.unauthorized()
      #end
      $util.qr($profile.put("owner", $subject))
    #end
  #end
#end
$util.toJson($ctx.prev.result)`;

export function verifyManagerProfileReads(resolvers: Record<string, CfnResolver>) {
  const matches = Object.values(resolvers).filter(
    (resolver) => resolver.typeName === "Query" && resolver.fieldName === "getManagerProfile",
  );
  const [resolver] = matches;
  // Never silently replace a new transformer response or skip this guard.
  if (
    matches.length !== 1 ||
    resolver.kind !== "PIPELINE" ||
    resolver.responseMappingTemplate?.trim() !== "$util.toJson($ctx.prev.result)"
  ) {
    throw new Error("Review the generated getManagerProfile pipeline before deploying.");
  }
  resolver.responseMappingTemplate = managerProfileResponse;
}
