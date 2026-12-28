# 3D house

Built by a colleague as a stand-alone page and connected to the tool here. `datos.js` is the only file
that talks to the tool (`/api/stock3d`, `src/services/houseService.ts`); the rest is the page itself.

- Boxes and places are the tool's own `StockPlacement` rows, the same as on the Locations page.
- Stock totals never change here. A count may register more boxes than the stock says; the Locations
  page then lists the difference.
- The house plan (walls, rooms, location codes) describes a private home. It is uploaded in the app and
  kept in the database. **Never commit it, or any real location code.**
- `vendor/` holds three.js r128 and ZXing 0.21.3 (camera scanning where the browser has no detector).
