# Grid view

Use **List** or **Grid** in the toolbar to set your results layout. Companion remembers the choice. Settings → Appearance and Getting started share these preferences.

- Results layout: List (default) or Grid.
- Grid card size: Compact (240px), Balanced (320px, default), Large (420px), or Extra large (540px). Previously saved custom widths remain available as a Current option. Responsive cards fill the available width and become one column on narrow screens. List thumbnail width stays separate.

The grid styles the native table rows in place. Titles, tags, category information, warnings, bookmarks, uploader links and visibility controls retain their original behavior. Metadata uses native column headings where available. Sorting links stay accessible. Grouped List and Grid results stack their version links and download icons from highest to lowest resolution. Hover over a link or icon for the format and size when available. **Show version details** expands the original results for comparison. Show filtered and Hard Pass restoration use the existing filter state. Newly loaded results join the same grid.

Grid title links show up to two lines by default. Turn off **View options → Truncate titles** to let titles wrap to their full length. Open **Details** beside **Tags** to show the stats, uploader, and category for that card. **Settings → Appearance → Show details in grid cards** opens the metadata on every card and remembers that choice across pages and sessions.

Tags are hidden by default in Grid. **Settings → Appearance → Show tags in grid cards** independently restores the native tag links. This only changes their presentation: tag filters, highlights and saved rules still apply. The preference persists across pages and sessions and participates in backup/restore. List tags retain their native display.

With the full tag list hidden, open **Tags** on a card to see its original tag links. Right-click a tag to assign a highlight. On a touch device, choose a tag and tap **Highlight**. Matching categories appear beside **Tags**. Toggle their labels under **Settings → Advanced settings → Appearance → Show highlight categories in Grid**.

Use **View options** beside the List and Grid switches. In Grid it offers card size, spacing, title truncation, tags, and details. In List it shows the column choices for tables with recognized column headings. Hidden sortable columns retain a **Sort** link. Changes apply immediately and are included in backups.

Covers fill the card width in both spacing modes. The cover, hover preview, and pinned image link to the torrent. Middle-click any of them to open the torrent in a new tab. Right-click the image to pin or unpin its preview, or choose **Pin preview** on the card. **View options → Spacing → Compact** sets the gap to 10 px in Companion’s Grid and also reduces the borders and gaps in Empornium’s native Cover Art grid. When results are in List view, **Switch to Grid** in Appearance applies the grid settings to those results.

Grid cards warm thumbnails throughout the loaded results, including backfilled rows. List thumbnails, Grid cards, and native Cover Art cards use the original once it has finished loading. Cards with neither image available show **Thumbnail unavailable** if the thumbnail fails. A confirmed missing thumbnail leaves other requests on the same host eligible. Hidden or grouped rows wait, and background tabs pause new requests.

Larger images load when you open an image preview. The preview can show the thumbnail while its larger image loads, and supported larger images can be reused from the cache the next time you request them. Scrolling or resizing preserves loaded thumbnails.

Use the **Animated Covers** switch beside **Show filtered** in the results toolbar. It starts off and remembers your choice across List, Grid, and the site's Cover Art view. If you enabled either of the earlier animation settings, the shared switch starts on. List playback shows inline covers even when **Inline thumbnails** is off. Companion queues full-size covers across the current results, including additional pages you load. Results in view get priority, and **Cover playback** in the header gauge includes off-screen downloads. The browser determines whether an image animates. Full-size downloads can use more data even for still covers. Covers play when visible and return to their thumbnails off-screen. Preloaded covers use the same cache limits as previews. New downloads pause in background tabs, and automatic loading and playback stay off while the system requests reduced motion.

Both autoplay controls are disabled when the system requests reduced motion. Companion keeps your choices and applies them again when reduced motion is turned off.

Layout changes do not fetch additional result pages, detail pages, galleries or torrent files. Existing image-host permissions and storage/cache limits apply. All preferences participate in backup, restore and preference Undo.

## Verification

`test/grid-view.test.mjs` exercises page-wide thumbnail warming, on-demand previews, missing thumbnails, layout switching, size presets, persistence, foreground handling and dynamic rows. The backfill regression covers missing thumbnails among a batch of 50 appended results.
