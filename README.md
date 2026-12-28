<p align="center">
  <img src="public/assets/gitleaf.svg" width="96" alt="Gitleaf icon">
</p>
<h1 align="center">Gitleaf</h1>
<p align="center">Sync an Overleaf project with a GitHub repository or just one folder.</p>
<p align="center">
  <img src="https://img.shields.io/badge/Chrome-116%2B-1967D2?logo=googlechrome&amp;logoColor=white" alt="Chrome 116 or later">
  <img src="https://img.shields.io/badge/Manifest-V3-087C60" alt="Manifest V3">
  <a href="https://github.com/Artlands/Gitleaf/releases/latest"><img src="https://img.shields.io/github/v/release/Artlands/Gitleaf?color=35383d&amp;logo=github&amp;logoColor=white" alt="Latest release"></a>
  <a href="https://github.com/Artlands/Gitleaf/releases"><img src="https://img.shields.io/github/downloads/Artlands/Gitleaf/total?label=asset%20downloads&amp;color=087C60" alt="Total GitHub release asset downloads" title="Downloads of all release files, including checksums"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-087C60" alt="MIT License"></a>
</p>
<p align="center">
  <a href="https://github.com/sponsors/Artlands"><img src="https://img.shields.io/badge/Sponsor-Artlands-bf3978?logo=githubsponsors&amp;logoColor=white" alt="Sponsor Artlands"></a>
  <a href="https://paypal.me/lijie0416"><img src="https://img.shields.io/badge/PayPal-paypal.me%2Flijie0416-00457C?logo=paypal&amp;logoColor=white" alt="Donate via PayPal"></a>
</p>

<p align="center">
  <img src="docs/sync.svg" width="820" alt="Push main.tex and figures/plot.pdf to the paper/ folder in a GitHub repository, or pull them back into Overleaf.">
</p>

Keep your paper alongside your code and data. Link Overleaf to `paper/` in
your repository and Gitleaf syncs `main.tex` with `paper/main.tex`. Files
outside that folder stay untouched.

Gitleaf runs in Chrome and works with free Overleaf accounts. You choose
when to sync and review the file list before each push or pull.

## Get started

Gitleaf requires **Chrome 116 or later**. If you’re creating a new GitHub
repository, add a README to give the default branch its first commit.

1. [Download Gitleaf v0.3.0](https://github.com/Artlands/Gitleaf/releases/download/v0.3.0/gitleaf.zip)
   and unzip it. See [GitHub Releases](https://github.com/Artlands/Gitleaf/releases/latest) for release notes.
2. In Chrome, open `chrome://extensions`, turn on **Developer mode**,
   and choose **Load unpacked**. Select the folder containing `manifest.json`.
3. [Create a fine-grained GitHub token](https://github.com/settings/personal-access-tokens/new).
   Select the repository and give **Contents** read and write access.
4. Open your project on [Overleaf](https://www.overleaf.com/project), click
   **Gitleaf** in Chrome’s extensions menu, paste the token, and choose **Save Token**.
5. Choose **Link to GitHub**. Select a repository, choose a branch with
   at least one commit, and enter an optional subfolder. Leave it blank to
   use the repository root. Choose **Link Project**.

## Using Gitleaf

| Choose | What happens after confirmation |
| --- | --- |
| **Push** | Gitleaf commits the Overleaf changes to the linked GitHub branch in one commit. |
| **Pull** | Gitleaf applies the GitHub changes to the open Overleaf project. |

Review the added, modified, and deleted paths. Choose **Confirm Push** or
**Confirm Pull** to proceed, or **Cancel** to leave both sides unchanged.

> [!IMPORTANT]
> On the first sync, every included source file appears as added. A file
> with the same path at the destination can be overwritten. Start with a
> backup and choose the side with the version you want to keep.

Later previews compare the source with the last successful sync. If you
edited the same file on both sides, merge those edits yourself first.
Gitleaf has no automatic merge. A pull writes files individually, so an
interrupted pull can leave some changes applied.

### Settings and privacy

Right-click the Gitleaf icon and choose **Options** to disconnect GitHub,
remove a project link, set a preferred branch, or add ignore patterns.
Gitleaf skips `*.aux`, `*.log`, `*.synctex.gz`, `.vscode/`, and source files
over 100 MiB.

Each push includes the Overleaf project ID in the commit message. Anyone
who can read the repository history can see it.

Gitleaf uses your existing Overleaf session and saves your GitHub token in
local Chrome extension storage. Files travel between your browser,
Overleaf, and GitHub. There’s no Gitleaf server or analytics.
[Read the privacy policy](PRIVACY.md).

## Support

[Get help](.github/SUPPORT.md) · [Report a bug or suggest a feature](https://github.com/Artlands/Gitleaf/issues/new)

If Gitleaf helps you write and collaborate, you can support development
through [GitHub Sponsors](https://github.com/sponsors/Artlands) or
[PayPal](https://paypal.me/lijie0416).

## Development

<details>
<summary>Build and test locally with Node.js and npm</summary>

Use Node.js 22.12 or later. From a terminal, run

```sh
git clone https://github.com/Artlands/Gitleaf.git
cd Gitleaf
npm ci
npm run lint
npx tsc --noEmit
npm test -- --run
npm run build
```

Load `dist/` using **Load unpacked**. After rebuilding, reload the extension
in `chrome://extensions` and refresh any open Overleaf tabs.

</details>

See the [design notes](DESIGN.md) for the sync algorithm and browser permissions.

## License

[MIT License](LICENSE) · Copyright © 2026 Artlands
