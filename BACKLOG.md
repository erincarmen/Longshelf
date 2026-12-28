# Backlog

## Before sharing with anyone

1. **Change and reset passwords.** Today the project owner sets every password in Supabase. Done when a person can change their own in the app and get back in after forgetting it. A reset email needs a mail service connected to Supabase.
2. **Safe sign-out on shared devices.** Today books stay on the device after signing out, and the next person to sign in would upload them to their own account. Done when a different person signing in starts with only their own books, and nothing unsynced is lost.
3. **Decide who can join.** Keep adding people by hand, or open sign-ups. Opening them needs the two items above, plus limits on misuse.

## Check over time

- The two `supabase/` files in the readme aren't on GitHub. Upload them so the setup steps aren't only on one computer.
- iPhone: the Home Screen app opens in Airplane Mode with the shelf intact.
- Supabase pauses free projects after about a week of little use. Opening the app most days should prevent it.

## Ideas, not decided

- **Tags,** so a book can be in To read and also in Books for vacation. Try single shelves for a while first.

## Known limits

- Automatic categories and covers are sometimes wrong. Both can be changed on the book. Descriptions can be missing or come from another edition.
- Two devices adding or editing offline merge the next time each one is online.

## Done

- 2026-12-28: Fixed covers changing back. One you pick now beats anything another device finds by itself.
- 2026-12-27: Every shelf is one long row (no more Show all), and sort moved up beside Add book.
- 2026-12-27: Edit shelves and Edit categories rebuilt around one list to drag, rename and remove from. Glass and matching pill shapes in every drawer.
- 2026-12-27: Glass buttons and menus, with view and search at the bottom of the screen.
- 2026-12-27: Edit categories: rename, add and remove, including all the empty ones at once.
- 2026-12-27: Pick for me and the Up next shelf, sort by page count, unknown page counts shown as a dash instead of 260.
- 2026-12-27: new app icon, one-tap add from search, "already on your shelf" note, drag-to-close drawers, tidier book details and menus. The header stays at the top while you scroll, with the current shelf's name under it. Opening a book blurs the others. Changes can be published to GitHub by Claude instead of by hand.
- 2026-12-26: renamed to Long Shelf, redesign, better cover search, categories, offline support, Supabase sync, custom shelves, covers shown untrimmed.
