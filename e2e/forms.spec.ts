// Forms: fill in the fields of a PDF form, save a real PDF, then open it in a fresh
// app instance and check that it is still a form, with the values filled in.
import { mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { FIXTURES, WORK_DIR } from "./paths";
import { FORM } from "./fixtures/make-pdfs.mjs";
import { type App, expect, launchApp, pageField, test, toast, unsavedDot } from "./app";

function outPath(name: string) {
  mkdirSync(join(WORK_DIR, "saved"), { recursive: true });
  return join(WORK_DIR, "saved", `${name}-${Date.now()}.pdf`);
}

async function openForm(app: App, file: string) {
  await app.drop([file]);
  await expect(pageField(app.page)).toHaveAttribute("data-tip", / of 1\b/);
}

const fields = (app: App) => ({
  name: app.page.getByLabel(FORM.name.label, { exact: true }),
  agree: app.page.getByRole("checkbox", { name: FORM.agree.label }),
  sex: app.page.getByRole("radio", { name: FORM.sex.label }),
  country: app.page.getByLabel(FORM.country.label, { exact: true }),
});

test.describe("forms", () => {
  const saved = outPath("form");
  test.use({ appOptions: { grants: [FIXTURES.form], saveTo: saved } });

  test("fills in a form in Read view; the saved PDF keeps the values and is still a form", async ({ app }) => {
    const { page } = app;
    await openForm(app, FIXTURES.form);
    const f = fields(app);

    // The fields show what the file holds.
    await expect(f.name).toHaveValue(FORM.name.value);
    await expect(f.agree).toHaveAttribute("aria-checked", "false");
    await expect(f.sex.first()).toHaveAttribute("aria-checked", "true");
    await expect(unsavedDot(page)).toHaveCount(0);

    await f.name.fill("Linh Nguyen");
    // A filled-in field under the pointer stays on white, so the file's old text
    // never shows through under the new.
    await f.name.hover();
    await expect(f.name).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await f.agree.click();
    await f.sex.last().click();
    await expect(f.sex.first()).toHaveAttribute("aria-checked", "false");
    await f.country.selectOption("Japan");
    await expect(unsavedDot(page)).toHaveCount(1);

    // Undo takes back the dropdown, redo puts it back.
    await page.getByRole("button", { name: /^Undo/ }).click();
    await expect(f.country).toHaveValue("0");
    await page.getByRole("button", { name: /^Redo/ }).click();
    await expect(f.country).toHaveValue("1");

    await page.getByRole("button", { name: /Save as/ }).click();
    await expect(toast(page, `Saved to ${basename(dirname(saved))}`)).toBeVisible();

    // The file is a form again (its field list is back), and the field's script is gone.
    const bytes = readFileSync(saved).toString("latin1");
    expect(bytes).toContain("/AcroForm");
    expect(bytes).not.toContain("app.alert");
    expect(bytes).not.toContain("NQSrc");

    const fresh = await launchApp({ grants: [saved] });
    try {
      await openForm(fresh, saved);
      const again = fields(fresh);
      // Read back from the saved file by the worker: names (the parent field is
      // there again) and values.
      await expect(again.name).toHaveValue("Linh Nguyen");
      await expect(again.agree).toHaveAttribute("aria-checked", "true");
      await expect(again.sex.first()).toHaveAttribute("aria-checked", "false");
      await expect(again.sex.last()).toHaveAttribute("aria-checked", "true");
      await expect(again.country).toHaveValue("1");
      // And it can be filled in again.
      await again.name.fill("Changed");
      await expect(unsavedDot(fresh.page)).toHaveCount(1);
    } finally {
      await fresh.close();
    }
  });
});
