import { hydrateRoot } from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";
import { getRouter } from "./router";
import { initEngine } from "@/lib/engine";
import { sendTimings } from "@/lib/health-api";
import { pageDrawn, pageStarted, startHealthMetrics } from "@/lib/health-metrics";

import "./styles.css";

initEngine();
const router = getRouter();

// App health: time each page from the click (or, for the first, from the browser's
// request) until its data is in. Only the page's pattern is kept, never a case number.
let first = true;
router.subscribe("onBeforeNavigate", (e) => {
  if (!e.pathChanged && !first) return;
  const name = router.matchRoutes(e.toLocation).at(-1)?.routeId;
  if (name && name !== "__root__") pageStarted(name, first ? 0 : undefined);
  first = false;
});
router.subscribe("onRendered", pageDrawn);
startHealthMetrics(sendTimings);

hydrateRoot(document, <RouterProvider router={router} />);
