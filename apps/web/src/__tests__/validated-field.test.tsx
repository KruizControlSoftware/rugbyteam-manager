import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vite-plus/test";
import { Input } from "../components/ui/input";
import { ValidatedField } from "../components/ui/validated-field";
import { clubFormSchema } from "../lib/club-validation";

test("each invalid field references its own floating error and keeps its existing help", () => {
  const html = renderToStaticMarkup(
    <>
      <ValidatedField message="Enter an alias">
        <Input aria-describedby="hint" />
      </ValidatedField>
      <ValidatedField message="Enter a team name">
        <Input />
      </ValidatedField>
    </>,
  );
  const ids = [...html.matchAll(/role="alert" id="([^"]+)"/g)].map((match) => match[1]);
  expect(new Set(ids).size).toBe(2);
  expect(html).toContain(`aria-describedby="hint ${ids[0]}"`);
  expect(html).toContain(`aria-describedby="${ids[1]}"`);
  expect(html.match(/aria-invalid="true"/g)).toHaveLength(2);
  expect(html.match(/absolute bottom-full/g)).toHaveLength(2);
});

test("valid controls retain their accessible description without an error", () => {
  const html = renderToStaticMarkup(
    <ValidatedField>
      <Input aria-describedby="hint" />
    </ValidatedField>,
  );
  expect(html).toContain('aria-describedby="hint"');
  expect(html).not.toContain('aria-invalid="true"');
  expect(html).not.toContain('role="alert"');
});

test("club fields report both errors and clear them independently before submitting trimmed names", () => {
  const defaults = { nationality: "NL", preferredLanguage: "en", alias: "", teamName: "" };
  const invalid = clubFormSchema.safeParse(defaults);
  expect(invalid.error?.issues.map((issue) => issue.path[0])).toEqual(
    expect.arrayContaining(["alias", "teamName"]),
  );
  const withAlias = { ...defaults, alias: "Scrum_NL" };
  const short = clubFormSchema.safeParse({ ...withAlias, teamName: " AB " });
  expect(short.error?.issues.map((issue) => issue.path[0])).toEqual(["teamName"]);
  expect(clubFormSchema.safeParse({ ...withAlias, teamName: "Club XV" }).success).toBe(true);
});
