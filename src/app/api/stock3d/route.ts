import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { UserRole } from "@prisma/client";
import { getCurrentUser } from "@/lib/auth";
import { DomainError } from "@/lib/domainError";
import {
  cancelReservation,
  countPlace,
  createItem,
  doWork,
  getHouseCatalog,
  getHouseState,
  identifyBarcode,
  importHousePlan,
  recogniseBarcode,
  reserveBoxes,
  setPerson,
  setPresence,
  startCount,
  undoMove,
  unlinkBarcode,
  updatePlace,
} from "@/services/houseService";

export const dynamic = "force-dynamic";

const canEdit = (role: UserRole) => role === UserRole.ADMIN || role === UserRole.FAMILY_SELLER;

const fail = (code: string, error: string, status: number) => NextResponse.json({ code, error }, { status });

/** Data of the 3D house. `?part=catalog` gives the plan and products, otherwise what is where now. */
export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", "Please sign in.", 401);
  const catalog = new URL(request.url).searchParams.get("part") === "catalog";
  const body = JSON.stringify(catalog ? await getHouseCatalog() : { ...(await getHouseState()), canEdit: canEdit(user.role) });
  // Open pages ask often: unchanged data is not sent again.
  const etag = `"${createHash("sha1").update(body).digest("base64url")}"`;
  const headers = { ETag: etag, "Cache-Control": "private, no-cache" };
  if (request.headers.get("if-none-match")?.includes(etag)) return new Response(null, { status: 304, headers });
  return new Response(body, { headers: { ...headers, "Content-Type": "application/json" } });
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", "Please sign in.", 401);
  if (!canEdit(user.role)) return fail("FORBIDDEN", "You cannot change stock.", 403);
  // Another site cannot send this type without asking first, so it cannot act for a signed-in user.
  if (!request.headers.get("content-type")?.startsWith("application/json")) return fail("VALIDATION_ERROR", "JSON expected.", 415);

  const actor = { actorId: user.id, actorName: user.name };
  try {
    const b = await request.json();
    const worker = { ...actor, person: Number.isInteger(b?.person) ? (b.person as number) : null };
    let data: unknown = null;
    switch (b?.op) {
      case "work":
        await doWork({ ...worker, id: String(b.id), type: b.type, lines: b.lines, reference: b.reference, reservation: b.reservation, channel: b.channel, inSheet: b.inSheet === true });
        break;
      case "count":
        await countPlace({ ...worker, location: b.location, items: b.items, whole: b.whole === true });
        break;
      case "reserve":
        await reserveBoxes({ ...worker, id: String(b.id), items: b.items, reference: b.reference });
        break;
      case "cancel":
        await cancelReservation({ ...worker, id: String(b.id) });
        break;
      case "person":
        await setPerson({ id: b.id, name: b.name });
        break;
      case "presence":
        await setPresence({ id: b.id, working: b.working === true });
        break;
      case "identify":
        await identifyBarcode({ ...actor, barcode: String(b.barcode), item: String(b.item), units: b.units });
        break;
      case "recognise":
        data = await recogniseBarcode({ ...actor, barcode: String(b.barcode) });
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
    if (b.op !== "presence") for (const p of ["/locations", "/inventory", "/receiving", "/house"]) revalidatePath(p);
    return NextResponse.json({ data });
  } catch (err) {
    if (err instanceof DomainError) return fail(err.code, err.message, 409);
    console.error("3D house:", err);
    return fail("ERROR", "Not saved.", 500);
  }
}
