# 3D house

Built by a colleague as a stand-alone page and connected to the tool here. `datos.js` is the only file
that talks to the tool (`/api/stock3d`, `src/services/houseService.ts`); the rest is the page itself.

- Boxes and places are the tool's own `StockPlacement` rows, the same as on the Locations page.
- "Stock arrived" and a direct sale change the tool's stock, next to the Google Sheet and the shops
  (`stockOfScan`). Boxes that are in the Sheet's stock already only get a place. An online sale comes
  off the stock when its order is read, not by its scan. A count never changes totals; the Locations
  page lists the difference.
- With `SHOP_PUSH=on` those changes also go to Shopify and bol (`stockPush.ts`), always as "2 more" or
  "1 less", never as a total. Without it nothing is written to a shop.
- An unknown box barcode is looked up in the set catalogue once and remembered (`barcodeService.ts`).
- A code nobody knows is linked by typing the set number once. A brown carton has a code of its own: it is
  remembered with the number of sets inside (`ProductBarcode.units`). LEGO's square code counts nothing.
- A place that was already counted opens with its saved boxes in the list, so scans are added to them;
  "Count again from zero" drops them. A count that would lower what was saved asks first: add or replace.
- In a count the same label read twice within a second counts once; the page offers "another box".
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
