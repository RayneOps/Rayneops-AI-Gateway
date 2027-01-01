import { chromium } from "playwright";
import { createHarness } from "../integration/harness.js";
import { TEST_OWNER_EMAIL, TEST_OWNER_PASSWORD } from "../integration/fixtures.js";
const url = "http://127.0.0.1:32871";
const h = await createHarness({ allowedOrigins: [url] });
try {
  await h.app.listen({ host: "127.0.0.1", port: 32871 });
  const browser = await chromium.launch({
    channel: process.platform === "win32" ? "msedge" : undefined,
    headless: true,
  });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(45000);
    page.on("response", (r) => process.stdout.write(new URL(r.url()).pathname + " " + r.status() + "\n"));
    page.on("pageerror", (e) => process.stdout.write(e.name + "\n"));
    await page.goto(url + "/admin");
    await page.getByLabel("email").fill(TEST_OWNER_EMAIL);
    await page.getByLabel("password").fill(TEST_OWNER_PASSWORD);
    await page.getByText("Sign in", { exact: true }).click();
    await page.getByRole("heading", { name: "Overview" }).waitFor();
    for (const name of [
      "Models",
      "Applications",
      "API Keys",
      "Budgets and Limits",
      "Usage Analytics",
      "Settings",
    ]) {
      await page.getByRole("button", { name, exact: true }).click();
      await page.getByRole("heading", { name, exact: true }).waitFor();
    }
    await page.getByText("Sign out").click();
    await page.getByLabel("email").waitFor();
  } finally {
    await browser.close();
  }
} finally {
  await h.close();
}
