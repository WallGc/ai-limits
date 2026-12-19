# AI Limits

Personal fork: [local changes and update instructions](FORK.md).

![AI Limits](docs/cover.png)

**Claude and ChatGPT usage limits right on the Windows 11 taskbar.**
How much of the 5-hour and weekly limit is left, and the exact time it resets — at a glance, without opening a tab.

- Remaining % and reset time for Claude and ChatGPT (Codex) on the left side of the taskbar
- Hover for details: 5-hour window, weekly limit, countdown to reset
- **Pace forecast** — “at this pace runs out ≈ 16:20”
- **Notifications** when you are running low (20% / 5%) and when the limit resets
- Sign in through your own browser (OAuth) — the app never sees your password; tokens are stored encrypted
- Hides automatically in fullscreen games and videos
- Light / dark theme follows the Windows taskbar
- 8 languages: English, Українська, Polski, Deutsch, Español, Français, Português, Русский
- Lives in the tray, starts with Windows, polite polling with back-off on rate limits

## Install
Download `AI-Limits-Setup-x.y.z.exe` from [Releases](https://github.com/freeman0204/ai-limits/releases/latest) and run it. Windows 10/11, x64, installs per user (no admin rights).
The installer is not code-signed yet, so SmartScreen may warn: **More info → Run anyway**.

## Build from source
```bash
npm install
npm start          # run
npm run build      # Windows installer → dist/
```
Requires Node.js 18+. Builds on Windows, macOS and Linux (no Wine needed).

## How it works
- Claude: `api.anthropic.com/api/oauth/usage` (same data as `/usage` in Claude Code)
- ChatGPT: `chatgpt.com/backend-api/wham/usage` (Codex limits on a ChatGPT plan)

Both endpoints are unofficial and may change. If you are already signed in to Claude Code or Codex CLI on this PC, the app picks that up too.

Translations live in `i18n.js` — copy the `en` block to add a language.

## License
MIT © Arthur Chereshnyuk ([artflow.dev](https://artflow.dev))
