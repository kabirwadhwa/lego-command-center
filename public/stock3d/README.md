# 3D house

Built by a colleague as a stand-alone page and connected to the tool here. `datos.js` is the only file
that talks to the tool (`/api/stock3d`, `src/services/houseService.ts`); the rest is the page itself.

- Boxes and places are the tool's own `StockPlacement` rows, the same as on the Locations page.
- Stock totals never change here: the Google Sheet and the shops set them. A count or an arrival may
  register more boxes than the stock says; the Locations page then lists the difference.
- "Sale" takes a box off its place. When the shop order reached the stock first, the box is already off
  its place and the scan only marks it as picked (`PlacementMove.picked`), so no box is taken twice.
- Reservations are notes for the people in the house. They do not change stock or what the shops offer.
- Every task is sent as one request with its own id: all of it is saved or nothing, and repeating it is
  harmless. The names people sign in with (badges USR-01 to USR-20) are labels, not accounts.
- Sample mode works in memory only.
- `fotos.js` draws product photos on the boxes, `figuras.js` the walking figures.
- The house plan (walls, rooms, location codes) describes a private home. It is uploaded in the app and
  kept in the database. **Never commit it, or any real location code.**
- `vendor/` holds three.js r128 and ZXing 0.21.3 (camera scanning where the browser has no detector).
