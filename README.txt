Update popup fix

Current page version: 2026.08.10.5

Changes:
- Added a Later button.
- Clicking Update now remembers that update attempt for the current tab/session.
- The same mismatched version will not immediately pop up again after reload.
- Later suppresses that exact version for the current tab/session.
- When version.json matches PAGE_VERSION, the temporary suppression state is cleared.

For a real release, version.json and PAGE_VERSION should normally match after deployment.

- rolled back to when the scraper didnt absuolutely got everything to hot reload the website to the new term