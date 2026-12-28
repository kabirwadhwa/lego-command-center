import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { UserRole } from "@prisma/client";
import { getCurrentUser } from "@/lib/auth";
import { DomainError } from "@/lib/domainError";
import {
  countPlace,
  createItem,
  getHouseCatalog,
  getHouseState,
  identifyBarcode,
  importHousePlan,
  moveBoxes,
  startCount,
  undoMove,
  unlinkBarcode,
  updatePlace,
} from "@/services/houseService";

export const dynamic = "force-dynamic";

const fail = (code: string, error: string, status: number) => NextResponse.json({ code, error }, { status });

/** Data of the 3D house. `?part=catalog` gives the plan and products, otherwise what is where now. */
export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", "Please sign in.", 401);
  const catalog = new URL(request.url).searchParams.get("part") === "catalog";
  const body = JSON.stringify(catalog ? await getHouseCatalog() : { ...(await getHouseState()), me: user.id });
  // Open pages ask often: unchanged data is not sent again.
  const etag = `"${createHash("sha1").update(body).digest("base64url")}"`;
  const headers = { ETag: etag, "Cache-Control": "private, no-cache" };
  if (request.headers.get("if-none-match")?.includes(etag)) return new Response(null, { status: 304, headers });
  return new Response(body, { headers: { ...headers, "Content-Type": "application/json" } });
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", "Please sign in.", 401);
  if (user.role !== UserRole.ADMIN && user.role !== UserRole.FAMILY_SELLER) return fail("FORBIDDEN", "You cannot change stock.", 403);
  // Another site cannot send this type without asking first, so it cannot act for a signed-in user.
  if (!request.headers.get("content-type")?.startsWith("application/json")) return fail("VALIDATION_ERROR", "JSON expected.", 415);

  const actor = { actorId: user.id, actorName: user.name };
  try {
    const b = await request.json();
    let data: unknown = null;
    switch (b?.op) {
      case "move":
        await moveBoxes({ ...actor, item: String(b.item), from: b.from || null, to: b.to || null, quantity: b.quantity });
        break;
      case "count":
        await countPlace({ ...actor, location: b.location, items: b.items, whole: b.whole === true });
        break;
      case "identify":
        await identifyBarcode({ ...actor, barcode: String(b.barcode), item: String(b.item) });
        break;
      case "unlink":
        await unlinkBarcode({ ...actor, barcode: String(b.barcode) });
        break;
      case "place":
        await updatePlace({ location: b.location, cap: b.cap, nota: b.nota, ver: b.ver });
        break;
      case "round":
        await startCount();
        break;
      case "create":
        data = await createItem({ ...actor, name: b.name, setNumber: b.setNumber });
        break;
      case "undo":
        await undoMove({ ...actor, id: String(b.id) });
        break;
      case "plan":
        data = await importHousePlan({ ...actor, plan: b.plan });
        break;
      default:
        return fail("VALIDATION_ERROR", "Unknown action.", 400);
    }
    for (const p of ["/locations", "/inventory", "/receiving", "/house"]) revalidatePath(p);
    return NextResponse.json({ data });
  } catch (err) {
    if (err instanceof DomainError) return fail(err.code, err.message, 409);
    console.error("3D house:", err);
    return fail("ERROR", "Not saved.", 500);
  }
}
