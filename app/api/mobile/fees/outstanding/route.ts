import { mobileRoute } from "@/lib/mobile/http";
import { getParentOutstanding } from "@/lib/mobile/fees";

/** GET /api/mobile/fees/outstanding — parents only: unpaid dues carried from previous months. */
export async function GET(request: Request) {
    return mobileRoute(request, async (user) => getParentOutstanding(user), { roles: ["PARENT"] });
}
