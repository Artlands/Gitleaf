# Gitleaf support

## Common questions

**Why does Gitleaf ask me to open a project?** Open the editor at
`https://www.overleaf.com/project/…` and refresh the tab after installing
or updating the extension. The project list and self-hosted Overleaf
instances aren’t supported.

**Why is my repository missing?** Check the token’s resource owner and
selected repositories in [GitHub settings](https://github.com/settings/tokens).
Grant **Contents** read and write access. To replace an expired token,
open **Gitleaf → Options → Account**, choose **Disconnect**, then reopen
the popup on your project. Disconnecting removes the local token. You can
also revoke it on GitHub.

**Why did Push fail?** Check that the branch exists, has a commit, and
allows direct pushes. If the branch requires a pull request, link a
writable branch and open a pull request on GitHub after pushing.

**Why do I see unexpected changes?** Cancel the preview. Check the branch,
subfolder, and ignore patterns. A preview shows changes since the last sync
for that link. If either side changed during review, check both copies and
start a new preview.

**What if Pull stops halfway?** Check the files in Overleaf before trying
again. Pull uses Overleaf’s internal editor endpoints, which can change.
Some files may already have been written. Save a copy of your work, refresh
the editor, and preview again. If a file is missing, check your backup and
Overleaf history.

## Report a problem or request a feature

[Search existing issues](https://github.com/Artlands/Gitleaf/issues) or
[open a new issue](https://github.com/Artlands/Gitleaf/issues/new). Include
your Chrome and Gitleaf versions, the action you chose, whether you linked
a subfolder, the steps to reproduce the issue, and the sanitized error message.

Issues are public. Keep tokens, session cookies, project IDs, private URLs,
and unpublished work out of screenshots and logs.

## Support development

You can [sponsor Artlands on GitHub](https://github.com/sponsors/Artlands)
or [donate via PayPal](https://paypal.me/lijie0416). Help and bug reports
are welcome regardless of financial support.
