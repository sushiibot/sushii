# Verify Discord settings locally

Run this check after changing a settings builder, modal or screening rule view. Existing HTML files can be stale. Use the current checkout and synthetic fixtures. This check never connects to a Discord guild, database or classifier.

From the worker directory, with Bun, Node 22+ and the shared Discord preview templates installed, run the following. The Playwright install stays outside the project.

```sh
tools="$HOME/.cache/sushii-settings-preview"
npm install --prefix "$tools" playwright@1.60.0
"$tools/node_modules/.bin/playwright" install chromium
export NODE_PATH="$tools/node_modules"
node scripts/check-settings-preview.mjs
```

The preview links to the bot’s local PNGs using synthetic emoji IDs. Set `ASSET_DIR` to the private asset checkout’s exports directory if it is not a sibling checkout named `sushii-assets`. Keep generated previews local.

The first run caches Basecoat and a fixed set of public fixture avatars and emoji. The browser rejects all network requests. Subsequent checks can run offline. To inspect only the raw API examples, run `bun scripts/preview-settings.ts /tmp/settings-spec.json`.

## Local renderer

The default template is `~/sushii/.claude/templates/discord-flow-preview.html`. Its sibling `discord-preview` directory contains the validator and renderer sources. The installed assets live under `~/github/claude-notes/sushii/previews/_assets`. Override the paths with `DISCORD_PREVIEW_TEMPLATE` and `DISCORD_PREVIEW_DIR` (the parent of `_assets`). These shared assets are external to this repository.

To refresh Discord web CSS, run `bun ~/sushii/.claude/templates/discord-preview/build-assets.ts`. Check that every module resolves. The renderer needs light theme support, localImages, fixed widths and discordPreviewReady. Run with `--skip-fetch` to reinstall the current shared renderer without refreshing CSS. Do not mix class maps and CSS from different builds.

## Inspect the evidence

- Open `settings-flow.html` in the output directory. Choose a fixed Web width to check wrapping. Fit content can widen the card. Inspect picker labels and descriptions under Options. Buttons are illustrative.
- Inspect `settings-shots/report.json`, `spec.json` and the matching `<screen>-<variant index>-<width>.png` images. The report records the Discord CSS build. Use only keys listed in the latest report. A nonzero exit or an incomplete run invalidates the check.
- The check runs the real builders. It validates the payloads, measures card overflow, checks message button labels, disabled states and bounds, compares tab positions across screens and counts navigation rows, and compares modal titles and text values. Review copy, hierarchy, warnings, long values and visible consequences separately. It does not pixel-diff against Discord.
- Review all five sections, hidden integrations, every AutoMod feature, the 16 settings forms, rule editing, testing, saving, recovery and expiry. Fixtures use local app icons, synthetic channels and simulated scores. Run the command and controller tests for behavior, permissions and stale interactions.
- Web widths simulate constraints. For release-sensitive changes, compare current staging with the same settings on Discord desktop and a narrow native phone. Check text scaling, keyboard and picker sheets, app emoji, button wrapping, visual order, open forms and return paths. Record the client version, theme and viewport with any discrepancy. A static preview cannot certify native-client parity.
