# Long Shelf

A personal reading shelf that runs in the browser. Books stand as spines or covers, and open in place to show a description and details.

**Live app:** https://erincarmen.github.io/Longshelf/ (the capital L matters)

## What it does

- **Shelves:** To read, Reading, Read and Did not finish, plus any you add. Edit shelves, in the … menu, adds, renames, removes and reorders them: drag a row by its two lines. A book sits on one shelf at a time.
- **Categories:** Fiction, Science & nature and so on, one per book. Filled in automatically from library subjects, or Apple Books genres when there are none. Editable on each book. Edit categories, in the … menu, adds, renames and removes them, and sorts them by most books, A to Z or your own order. The categories across the top follow it. Removed ones can be added back. Ones you add are filled in by hand.
- **Getting around:** two round glass buttons float at the bottom: the left one swaps spines and covers, the right one searches your shelf. Add book, sort and the … menu are at the top. Every shelf is one long row you scroll sideways, with no limit on books. the header stays at the top as you scroll, with the current shelf's name under it. Opening a book blurs the others until you close it.
- **Add a book:** search by title, author or ISBN. Tap + To read to add a result at once, or tap the book to check its details, shelf and cover first. Results you already own say which shelf they're on.
- **Pick for me:** on the To read shelf. Shows random books from it, one at a time, and moves the ones you like to a shelf called Up next, which appears the first time you use it. Can be narrowed by length and category.
- **Page counts:** looked up automatically. A dash means nobody knows. Sort by page count puts the shortest first.
- **Descriptions:** looked up when you open a book, and shown when you add one. Some books have none.
- **Rating and notes:** folded away on each book. Tap to open.
- **Covers:** found automatically. Change cover, in the open book's … menu, lets you pick another, paste a link or use a photo. A cover you pick is kept on every device: automatic searches never replace it.
- **Import and export:** Goodreads `.csv` in, Long Shelf backup `.json` in and out. Importing a backup replaces the shelf. Importing from Goodreads only adds books you don't have. On the iPhone Home Screen app, export opens the share sheet: pick Save to Files.
- **Offline:** opens without a connection once you've visited it.
- **Sync:** sign in on each device to keep them the same.

On iPhone, open the live app in Safari, then Share > Add to Home Screen. The Home Screen app has its own storage, so sign in there too.

## Files

| File | What it is |
|---|---|
| `index.html` | The whole app: page, styles and code |
| `sync.js` | Sync with Supabase. The two settings at the top say which project |
| `sw.js` | Makes the app open offline |
| `manifest.json`, `icons/` | Name and icon for the Home Screen |
| `supabase/schema.sql` | Creates the database table and its access rules. Not in the GitHub repo yet |
| `supabase/SETUP.md` | How to set up sync from scratch. Not in the GitHub repo yet |
| `BACKLOG.md` | What's next |
| `Backups/` | Personal library files. Never upload: this repo is public |

There is no build step. The files here are exactly what runs.

## Updating the live app

1. Ask Claude to make the change and publish it to the `main` branch, or upload the changed files to the GitHub repo yourself. If `index.html` and `sync.js` both changed, upload them together.
2. GitHub Pages publishes in about a minute. Open the app while online to get the new version.

Changed an icon? Raise `VERSION` in `sw.js` too, so devices drop the saved one. An iPhone keeps the old Home Screen icon until you remove the app and add it again. That can erase the books stored in it, so sync or export a backup first.

## How it works

- **Books live on each device first,** in the browser's storage, so the app is fast and works offline. Sync copies changes to Supabase and brings back changes from other devices.
- **Two devices change the same book:** the newest edit wins. Notes from both are kept.
- **Access:** each signed-in person can reach only their own rows. Signed-out visitors get nothing. The key in `sync.js` is the publishable one and is meant to be public. The secret key must never go in a file here. Whoever owns the Supabase project can see everyone's books and notes in its dashboard.
- **Accounts:** sign-ups are off. The project owner adds people in Supabase.
- **Book data:** Open Library first, then Apple Books. Descriptions try Apple Books first.

### Don't change these names

They are where saved data lives. Renaming one makes that data seem to disappear.

| Name | Holds |
|---|---|
| `spine_note_shelf_v1` | Books (the app's old name, kept on purpose) |
| `spine_note_prefs_v1` | View, sort and category choice |
| `long_shelf_shelves_v1` | Shelf names and order, and category changes |
| `long_shelf_about_v1` | Descriptions. Safe to lose: they are looked up again, and they don't sync or export |
| `long_shelf_sync_v1`, `long_shelf_auth_v1` | Sync record and sign-in |
| `_shelves` | The row in the Supabase `books` table that carries the shelves |
