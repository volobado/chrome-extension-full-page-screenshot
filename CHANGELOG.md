# Changelog

## 1.1.0

Capture now either works or says why. The first release failed silently on
every path, which made it look like the buttons did nothing at all.

- Errors reach the user: a system notification with the actual reason, plus a
  red badge on the toolbar icon for when notifications are muted at the OS
  level. Previously every failure went to the service worker console only.
- Pages the browser protects (`chrome://`, `view-source:`, the extension
  stores, local files) are detected and explained in the popup before the
  click, instead of producing nothing. This needed the `tabs` permission:
  without it `chrome.tabs.query` returns no URL and the existing guard could
  never match.
- Full-page capture is paced at 600 ms per frame. Chrome allows two
  `captureVisibleTab` calls per second and drops the rest, so the previous
  150 ms interval lost roughly two thirds of the frames.
- Concurrent captures are serialized, and a capture aborts if the user
  switches tabs mid-run - the browser grabs whatever tab is on screen, so
  frames of an unrelated page used to be spliced into the stitch.
- Screenshots are removed from `chrome.storage.local` as soon as the editor
  reads them, orphans older than 15 minutes are swept, and `unlimitedStorage`
  is requested. Sessions used to accumulate forever against a 10 MB quota.
- Stitching uses the scroll offset each frame was actually taken at, which
  handles the short last row and horizontally scrollable pages. Oversized
  results are scaled down to the canvas limits rather than coming out black.
- Lazy images are warmed up by scrolling the page once before capturing.
- `position: sticky` elements are demoted to `static` instead of hidden, so
  ordinary content is no longer cut out of the screenshot. Fixed headers stay
  visible on the first frame and are hidden on the rest.
- Undo and redo restore the base image, so cropping and pixelation can be
  undone. Pixelation no longer loses the blur to a race with the redraw.
- Export actions chosen in the popup wait for the image to load instead of a
  300 ms timer that could save a blank file.
- The all-tabs capture shows a thumbnail strip of every tab, skips protected
  pages and returns to the tab it started from.
- Screen capture runs from a button inside the editor, because the browser
  refuses `getDisplayMedia` without a gesture on the page.
- Settings that existed but did nothing now apply: filename template, default
  format, PDF mode, JPEG quality. A maintenance section shows the space used
  by unclaimed captures and clears them.
- `web_accessible_resources` was removed; it exposed the extension to every
  site without being needed.

## 1.0.0

First release: full page, visible area, selection, screen and all-tabs
capture, an annotation editor, and export to PNG, JPG, PDF and the clipboard.
