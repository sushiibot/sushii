// Local visual check. See scripts/settings-preview.md for renderer and browser setup.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const template =
  process.env.DISCORD_PREVIEW_TEMPLATE ??
  join(homedir(), "sushii/.claude/templates/discord-flow-preview.html");
const out =
  process.env.DISCORD_PREVIEW_DIR ??
  join(homedir(), "github/claude-notes/sushii/previews");
const assets = join(out, "_assets");
const file = join(out, "settings-flow.html");
const shots = join(out, "settings-shots");
const read = (path) => readFileSync(path, "utf8");
mkdirSync(shots, { recursive: true });
const payloadFile = join(shots, "spec.json");
execFileSync(
  "bun",
  [fileURLToPath(new URL("preview-settings.ts", import.meta.url)), payloadFile],
  { stdio: "inherit" },
);
const spec = JSON.parse(read(payloadFile));
const views = spec.sections.flatMap((section) =>
  section.items
    .filter((i) => i.id)
    .flatMap((item) =>
      (item.variants ?? [{}]).map((variant, index) => ({
        ...item,
        variants: undefined,
        ...variant,
        key: item.id + "-" + index,
      })),
    ),
);
if (
  !views.length ||
  views.some((v) => v.provenance !== "executed" || !v.payload)
)
  throw Error("Missing executed payload");
const build = read(join(assets, "discord-classmap.js")).match(
  /DISCORD_BUILD = "(\d+)"/,
)?.[1];
if (
  !build ||
  !read(join(assets, "discord.css")).includes("build " + build + ")")
)
  throw Error("Discord classmap and CSS builds differ");
const cache = join(assets, "settings-cache");
mkdirSync(cache, { recursive: true });
async function cached(url) {
  const path = join(cache, encodeURIComponent(url));
  if (!existsSync(path)) {
    const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw Error(url + " " + response.status);
    writeFileSync(path, Buffer.from(await response.arrayBuffer()));
  }
  return path;
}
const basecoat =
  "https://cdn.jsdelivr.net/npm/basecoat-css@1.0.2/dist/basecoat.cdn.min.css";
const relativeAsset = (url) =>
  "_assets/settings-cache/" + encodeURIComponent(encodeURIComponent(url));
const urls = [
  ...[0, 3].map((n) => `https://cdn.discordapp.com/embed/avatars/${n}.png`),
  ...["2705", "1f4ac", "2796", "26a0", "1f4e2", "274c"].map(
    (id) =>
      `https://cdn.jsdelivr.net/gh/jdecked/twemoji@15.1.0/assets/svg/${id}.svg`,
  ),
];
await Promise.all([basecoat, ...urls].map(cached));
spec.localImages = Object.fromEntries(
  urls.map((url) => [url, relativeAsset(url)]),
);
const worker = fileURLToPath(new URL("../", import.meta.url));
const exportsDir =
  process.env.ASSET_DIR ?? join(worker, "../../../sushii-assets/exports");
for (const [id, name] of Object.entries(spec.emojiFiles)) {
  const asset = [
    join(exportsDir, "emoji", name + ".png"),
    join(worker, "assets", name + ".png"),
  ].find(existsSync);
  if (!asset)
    throw Error(
      "Missing " +
        name +
        " emoji. Set ASSET_DIR to the sushii-assets exports directory.",
    );
  const filename = "emoji-" + name + ".png";
  const link = join(cache, filename);
  if (!existsSync(link)) symlinkSync(asset, link);
  for (const size of [44, 48, 96]) {
    spec.localImages[
      `https://cdn.discordapp.com/emojis/${id}.webp?size=${size}`
    ] = "_assets/settings-cache/" + filename;
  }
}
const html = read(template)
  .replace(
    /<script type="application\/json" id="flow-spec">[\s\S]*?<\/script>/,
    () =>
      '<script type="application/json" id="flow-spec">' +
      JSON.stringify(spec).replaceAll("<", "\\u003c") +
      "</script>",
  )
  .replace(/^.*https:\/\/fonts\.g.*$/gm, "")
  .replace(basecoat, relativeAsset(basecoat));
writeFileSync(file, html);
execFileSync(
  "bun",
  [join(template, "../discord-preview/validate-spec.mjs"), file, "--warn"],
  { stdio: "inherit" },
);
const browser = await chromium.launch();
const errors = new Set();
const results = [];
try {
  const page = await browser.newPage();
  page.on("pageerror", (err) => errors.add(err.message));
  await page.route(/^https?:/, async (route) => {
    errors.add("Uncached resource " + route.request().url());
    await route.abort();
  });
  await page.goto(pathToFileURL(file).href);
  await page.evaluate(async () => {
    if (
      !window.discordPreviewReady ||
      !window.DiscordPreview?.themes().includes("light")
    )
      throw Error(
        "Update shared Discord renderer and chrome before checking settings",
      );
    await window.discordPreviewReady;
  });
  const count = await page.locator(".pv-screen").count();
  if (count !== new Set(views.map((v) => v.id)).size)
    throw Error("Missing preview cards");
  // Mount at the specified width directly. The gallery's fit-to-content mode can conceal overflow.
  await page.evaluate(() => {
    document.body.replaceChildren();
    document.body.style.margin = "0";
  });
  for (const [width, theme] of [
    [720, "dark"],
    [360, "dark"],
    [320, "light"],
  ]) {
    await page.setViewportSize({ width, height: 900 });
    for (const view of views) {
      const row = await page.evaluate(
        async ({ view, spec, width, theme }) => {
          const dp = window.DiscordPreview;
          dp.setTheme(theme);
          let host = document.getElementById("snapshot");
          if (!host) {
            host = document.createElement("div");
            host.id = "snapshot";
            document.body.append(host);
          }
          const { issues, ready } = dp.mount(host, view, spec);
          await ready;
          const root = host.shadowRoot;
          const body = root.querySelector(".dc-body");
          await Promise.all(
            [...root.querySelectorAll("img")].map((img) =>
              img.decode().catch(() => {}),
            ),
          );
          await new Promise((r) =>
            requestAnimationFrame(() => requestAnimationFrame(r)),
          );
          const failures = issues.map((i) => i.message);
          if (
            !root.querySelector("[data-dp-css]").sheet ||
            !getComputedStyle(body).getPropertyValue("--font-primary")
          )
            failures.push("missing CSS");
          if (
            body.clientWidth !== width ||
            !body.clientHeight ||
            body.scrollWidth > width + 1
          )
            failures.push("width " + body.scrollWidth + "/" + body.clientWidth);
          if (body.innerText.includes("unsupported component"))
            failures.push("unsupported component");
          if ([...root.querySelectorAll("img")].some((i) => !i.naturalWidth))
            failures.push("missing image");
          const buttons = [...body.querySelectorAll("button")];
          for (const b of buttons) {
            const rect = b.getBoundingClientRect();
            if (
              rect.left < -1 ||
              rect.right > width + 1 ||
              !rect.width ||
              !rect.height
            )
              failures.push("button outside card " + b.innerText);
          }
          let navRows = 0;
          let tabPositions;
          if (view.payload.type !== 9) {
            const expected = [];
            function collect(n) {
              if (n.type === 2) expected.push([n.label ?? "", !!n.disabled]);
              n.components?.forEach(collect);
              if (n.accessory) collect(n.accessory);
            }
            collect(view.payload);
            const tabs =
              view.payload.components?.[0]?.components?.[0]?.components;
            if (tabs?.[0]?.custom_id?.startsWith("settings:tab:")) {
              navRows = new Set(
                buttons
                  .slice(0, tabs.length)
                  .map((b) => Math.round(b.getBoundingClientRect().top)),
              ).size;
              tabPositions = buttons.slice(0, tabs.length).map((b) => {
                const { x, y } = b.getBoundingClientRect();
                return [
                  Math.round(x - buttons[0].getBoundingClientRect().x),
                  Math.round(y - buttons[0].getBoundingClientRect().y),
                ];
              });
              if (
                tabs.length !== 5 ||
                tabs.filter((t) => t.emoji?.id).length !== 4
              )
                failures.push("missing tabs or custom tab icons");
              if (width >= 720 && navRows > 1)
                failures.push("navigation wraps to " + navRows + " rows");
            }
            const actual = buttons.map((b) => [
              b.textContent.trim(),
              b.disabled,
            ]);
            if (JSON.stringify(expected) !== JSON.stringify(actual))
              failures.push("button labels or disabled states differ");
          } else {
            const dialog = body.querySelector('[role="dialog"]');
            if (dialog?.getAttribute("aria-label") !== view.payload.data.title)
              failures.push("missing modal title");
            const inputs = view.payload.data.components
              .map((c) => c.component)
              .filter((c) => c?.type === 4);
            const rendered = [
              ...body.querySelectorAll('textarea,input[type="text"]'),
            ];
            if (
              inputs.length !== rendered.length ||
              inputs.some((c, i) => rendered[i].value !== (c.value ?? ""))
            )
              failures.push("modal text inputs differ");
          }
          return {
            key: view.key,
            width,
            theme,
            height: body.clientHeight,
            navRows,
            tabPositions,
            failures,
          };
        },
        { view, spec: { ...spec, sections: undefined }, width, theme },
      );
      if (row.tabPositions) {
        const baseline = results.find(
          (r) => r.width === width && r.tabPositions,
        );
        if (
          baseline &&
          JSON.stringify(row.tabPositions) !==
            JSON.stringify(baseline.tabPositions)
        )
          row.failures.push("tab positions changed");
      }
      results.push(row);
      for (const failure of row.failures)
        errors.add(view.key + " " + width + " " + failure);
      await page.locator("#snapshot").screenshot({
        path: join(shots, view.key + "-" + width + ".png"),
        animations: "disabled",
      });
    }
  }
} finally {
  await browser.close();
}
writeFileSync(
  join(shots, "report.json"),
  JSON.stringify({ build, results, errors: [...errors] }, null, 2),
);
console.log(
  file,
  build,
  views.length,
  "cases,",
  results.length,
  "renders,",
  errors.size,
  "problems",
);
if (errors.size) {
  console.error([...errors].slice(0, 20));
  process.exitCode = 1;
}
