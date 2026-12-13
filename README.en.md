[简体中文](README.md) · **English**

# Remotion

> **Turn React components into video and render a new cut when your visuals or data change.**

Start from a Remotion template in DeepSeek Harness. Arrange scenes, assets and audio, then inspect individual frames in Remotion Studio. Render an MP4 locally and keep the React source for future revisions. Requires DSH `>=0.2.2-rc.1`.

[![npm](https://img.shields.io/npm/v/dsh-remotion)](https://www.npmjs.com/package/dsh-remotion) [![downloads](https://raw.githubusercontent.com/STARDUSTLC666/dsh-suite/npm-downloads/assets/dsh-remotion-downloads.svg)](https://www.npmjs.com/package/dsh-remotion) [![total downloads](https://raw.githubusercontent.com/STARDUSTLC666/dsh-suite/npm-downloads/assets/dsh-remotion-total-downloads.svg)](https://www.npmjs.com/package/dsh-remotion)

**[Features](#features) · [Install](#install) · [Workflow](#start-using-it) · [Full guide](https://github.com/STARDUSTLC666/dsh-remotion/blob/master/docs/REFERENCE.en.md)**

<picture>
  <source media="(prefers-color-scheme: dark) and (max-width: 640px)" srcset="https://raw.githubusercontent.com/STARDUSTLC666/dsh-remotion/master/docs/assets/intro/workflow-en-mobile-dark.svg">
  <source media="(max-width: 640px)" srcset="https://raw.githubusercontent.com/STARDUSTLC666/dsh-remotion/master/docs/assets/intro/workflow-en-mobile-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/STARDUSTLC666/dsh-remotion/master/docs/assets/intro/workflow-en-dark.svg">
  <img src="https://raw.githubusercontent.com/STARDUSTLC666/dsh-remotion/master/docs/assets/intro/workflow-en-light.svg" alt="Turn React projects into videos from DSH. · workflow illustration" width="100%">
</picture>

## Features

| Pillar | Capabilities |
| :--- | :--- |
| **OP-DSH Director Console** | Recessed Live Stage Monitor (`16:9`/`9:16`/`1:1`, `TC` timecode & 24-LED matrix), tactile parameter strip & scrubbable Video/Caption/Pace timeline; 1-click toggle to classic **Form** |
| **Official Skills & Templates** | 13 bundled official Remotion skills (pinned `4.0.545`), starter templates, project search, media ordering & archive restore |
| **Studio Preview & Export** | Managed renderer setup, official Remotion Studio motion checks, local HD MP4 rendering & editable project backups |
| **Unified Themes & Fonts** | Compatibility revision targets DSH `>=0.2.2-rc.1` (rc1/rc3 service validation; see matrix for UI limits) with 13 bright studio themes and 8 dual-layer font pairings (default: style-matched font) synced across plugins |

<details>
<summary>See a workbench example</summary>

![Remotion workbench](https://raw.githubusercontent.com/STARDUSTLC666/dsh-remotion/master/docs/assets/intro/screen-en.webp)

Captured in a local DeepSeek Harness environment (Bright 8-Bit theme) with sample data.

</details>

## Install

Open **Plugins** in the DSH desktop app and install `dsh-remotion`, or use the CLI:

```bash
dsh plugin --profile desktop add dsh-remotion
```

For the web profile, replace `desktop` with `web`. Version 0.13.8 supports DSH `>=0.2.2-rc.1`; the rc.1 and rc.3 hosts require Node `>=24.9.0`. See the [upgrade guide](UPGRADE_GUIDE.md) and [compatibility matrix](COMPATIBILITY_MATRIX.md) for rollback and validation limits.

## Start using it

1. Start with **Title card**, **Product card** or **Slideshow**. If you already have projects, choose **New video** or open a project to continue editing.
2. Set the title, aspect ratio and duration (3–30 seconds). Edit the script in Director or switch to Form for numeric entry. The monitor previews the layout.
3. Choose **Save and add media**. Allow two seconds per slide. Reordering images saves immediately. Captions stay on their original pages, so check each pairing. Your source files stay untouched.
4. Prepare the renderer in **Environment** on first use. Save and open Studio to check animation, sound and background video. If the slides need more time, apply the suggested duration and save again.
5. Stop Studio preview and review the export summary. The rendered MP4 opens in the player. Check the revision when editing later and download earlier files from **Exports**. The library supports search, sorting and archive recovery.

### Example prompt

> Create a React video project. Confirm the structure and script, preview in Studio, then export MP4.

## Before you start

- Prepare the managed rendering environment in **Environment** on first use; re-render after editing a project.
- **Skills & runtime**: Bundled skills and renderer are pinned to `4.0.545` (all 13 official skills + license guide); plugin updates never overwrite existing user projects or lockfiles.
- If Desktop cannot detect installed Node/npm, verify its launch `PATH` (e.g., `/opt/homebrew/bin` or `/usr/local/bin`) and restart DSH. See [usage guide](docs/USAGE.en.md) and [skill sync](docs/SKILL-SYNC.md).

## Plugin updates

Check updates at the bottom of the workbench or native plugin details. Automatic checks are on by default; **automatic installation is off**. Suite-managed components update with their bundle.

## Documentation & feedback

- [Full usage, configuration and limits](https://github.com/STARDUSTLC666/dsh-remotion/blob/master/docs/REFERENCE.en.md) · [Release notes](https://github.com/STARDUSTLC666/dsh-remotion/blob/master/CHANGELOG.md) · [Validation history](https://github.com/STARDUSTLC666/dsh-remotion/blob/master/docs/VALIDATION.md)
- Stars, [Issues](https://github.com/STARDUSTLC666/dsh-remotion/issues), and [PRs](https://github.com/STARDUSTLC666/dsh-remotion/pulls) are welcome (strip credentials first).

## License

[MIT](https://github.com/STARDUSTLC666/dsh-remotion/blob/master/LICENSE)

<a id="what-it-does"></a>
<a id="requirements-and-configuration"></a>
<a id="skills-and-runtime-versions"></a>
