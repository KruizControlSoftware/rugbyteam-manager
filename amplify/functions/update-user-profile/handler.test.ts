import { beforeEach, expect, test, vi } from "vite-plus/test";
import { CopyObjectCommand, DeleteObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import type * as S3 from "@aws-sdk/client-s3";
import { handler } from "./handler";

const mock = vi.hoisted(() => ({
  get: vi.fn(),
  list: vi.fn(),
  graphql: vi.fn(),
  send: vi.fn<
    (
      cmd: CopyObjectCommand | DeleteObjectCommand | HeadObjectCommand,
    ) => Promise<Partial<S3.HeadObjectCommandOutput>>
  >(),
}));
vi.mock("aws-amplify", () => ({ Amplify: { configure: vi.fn() } }));
vi.mock("aws-amplify/data", () => ({
  generateClient: () => ({
    models: { ManagerProfile: { get: mock.get, list: mock.list } },
    graphql: mock.graphql,
  }),
}));
vi.mock("@aws-amplify/backend/function/runtime", () => ({
  getAmplifyDataClientConfig: async () => ({}),
}));
vi.mock("$amplify/env/update-user-profile", () => ({ env: { AVATAR_BUCKET_NAME: "test" } }));
vi.mock("@aws-sdk/client-s3", async (importOriginal) => ({
  ...(await importOriginal<typeof S3>()),
  S3Client: class {
    send = mock.send;
  },
}));
const suffix = "eu-central-1:12345678-1234-1234-1234-123456789012/owner/avatar-new.jpg";
const staged = "avatar-staging/" + suffix;
const permanent = "avatars/" + suffix;
const old = permanent.replace("new", "old");
let profile = { id: "club", owner: "owner", avatarKey: old };
function upload(key: string) {
  return handler({
    identity: { sub: "owner" },
    arguments: { managerProfileId: "club", avatarKey: key },
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  profile = { id: "club", owner: "owner", avatarKey: old };
  mock.get.mockImplementation(async () => ({ data: { ...profile } }));
  mock.list.mockResolvedValue({ data: [] });
  mock.graphql.mockImplementation(async ({ variables }) => {
    Object.assign(profile, variables.input);
    return { data: { updateManagerProfile: profile } };
  });
  mock.send.mockImplementation(async (c) =>
    c.constructor === HeadObjectCommand
      ? { ETag: "version", ContentLength: 500, ContentType: "image/jpeg" }
      : {},
  );
});
test("avatar writes require an owned staging path and profile", async () => {
  await expect(upload(permanent)).rejects.toThrow("does not belong");
  await expect(upload(staged.replace("owner", "other"))).rejects.toThrow("does not belong");
  profile.owner = "other";
  await expect(upload(staged)).rejects.toThrow("Not authorized");
  expect(mock.send).not.toHaveBeenCalled();
  expect(mock.graphql).not.toHaveBeenCalled();
});
test("an interrupted copy leaves a marker and the next attempt cleans it before replacing", async () => {
  mock.send
    .mockResolvedValueOnce({ ETag: "version", ContentLength: 500, ContentType: "image/jpeg" })
    .mockRejectedValueOnce(new Error("copy interrupted"));
  await expect(upload(staged)).rejects.toThrow("copy interrupted");
  expect(profile).toMatchObject({
    avatarKey: old,
    avatarCleanupKey: permanent,
    avatarUpdateLeaseToken: null,
  });
  await expect(upload(staged)).resolves.toBe(true);
  expect(profile).toMatchObject({
    avatarKey: permanent,
    avatarCleanupKey: null,
    avatarUpdateLeaseToken: null,
  });
  const calls = mock.send.mock.calls.map(([cmd]) => cmd);
  expect(calls[2]).toBeInstanceOf(DeleteObjectCommand);
  expect(calls[2]?.input.Key).toBe(permanent);
  expect(calls[4]).toBeInstanceOf(CopyObjectCommand);
  expect(calls[4]?.input).toMatchObject({
    CopySourceIfMatch: "version",
    ContentType: "image/jpeg",
    MetadataDirective: "REPLACE",
  });
  expect(calls.at(-1)?.input.Key).toBe(old);
});
test("invalid staging metadata cannot be copied to permanent storage", async () => {
  mock.send.mockResolvedValueOnce({ ContentType: "text/html", ETag: "v", ContentLength: 500 });
  await expect(upload(staged)).rejects.toThrow("JPEG");
  expect(mock.send).toHaveBeenCalledTimes(1);
  expect(profile.avatarKey).toBe(old);
});
