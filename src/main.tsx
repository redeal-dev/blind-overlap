import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles/tokens.css";
import "./styles/app.css";
import { parseFragment, type JoinBootstrap } from "./protocol/terms";
import { CreateDealPage } from "./ui/CreateDealPage";
import { JoinDealPage } from "./ui/JoinDealPage";
import { Layout, PageHead } from "./ui/Layout";
import { VerifyPage } from "./ui/VerifyPage";
import { WhyPage } from "./ui/WhyPage";

type Route =
  | { name: "create" }
  | { name: "join"; dealId: string }
  | { name: "why" }
  | { name: "verify" }
  | { name: "notfound" };

function normalizePath(pathname: string): string {
  return pathname.replace(/\/{2,}/g, "/").toLowerCase();
}

function parseRoute(pathname: string): Route {
  pathname = normalizePath(pathname);
  if (pathname === "/") return { name: "create" };
  if (pathname === "/why" || pathname === "/why/") return { name: "why" };
  if (pathname === "/verify" || pathname === "/verify/") return { name: "verify" };
  const match = /^\/join\/([^/]+)\/?$/.exec(pathname);
  return match ? { name: "join", dealId: match[1] } : { name: "notfound" };
}

// Bootstrap (before React renders): parse the #fragment into RAM once, then scrub the address bar.
// Keeping this outside React makes it safe under React 19 <StrictMode> double-invocation.
const bootPath = normalizePath(window.location.pathname);
let bootJoin: JoinBootstrap | null = null;
if (bootPath === "/join" || bootPath.startsWith("/join/")) {
  if (/^\/join\/d_[0-9a-f]{64}\/?$/.test(bootPath)) {
    bootJoin = {
      secret: parseFragment(window.location.hash),
      hadFragment: window.location.hash.length > 1,
    };
  }
  history.replaceState({}, "", window.location.pathname.replace(/^\/+/, "/"));
}

function App() {
  const [view, setView] = useState<{ route: Route; epoch: number }>(() => ({
    route: parseRoute(bootPath),
    epoch: 0,
  }));
  const joinRef = useRef<JoinBootstrap | null>(bootJoin);
  const discardRef = useRef<(() => void) | null>(null);
  const [leaveMessage, setLeaveMessage] = useState<string | null>(null);

  const discardActive = () => {
    discardRef.current?.();
    discardRef.current = null;
    const secret = joinRef.current?.secret;
    if (secret) secret.p0Bytes.fill(0);
    joinRef.current = null;
  };

  useEffect(() => {
    bootJoin = null;
    const onPop = () => {
      discardActive();
      setLeaveMessage(null);
      setView((v) => ({ route: parseRoute(window.location.pathname), epoch: v.epoch + 1 }));
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    if (!leaveMessage) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [leaveMessage]);

  const newCheck = () => {
    if (leaveMessage && !window.confirm(leaveMessage)) return;
    discardActive();
    setLeaveMessage(null);
    if (window.location.pathname !== "/") window.history.pushState({}, "", "/");
    setView((v) => ({ route: { name: "create" }, epoch: v.epoch + 1 }));
    window.scrollTo(0, 0);
  };

  const { route, epoch } = view;
  return (
    <Layout
      onNewCheck={newCheck}
      leaveActive={leaveMessage !== null}
      whyActive={route.name === "why"}
      verifyActive={route.name === "verify"}
    >
      {route.name === "create" && (
        <CreateDealPage key={`create-${epoch}`} setLeaveGuard={setLeaveMessage} discardRef={discardRef} />
      )}
      {route.name === "join" && (
        <JoinDealPage
          key={`join-${epoch}`}
          dealId={route.dealId}
          bootstrap={joinRef.current}
          setLeaveGuard={setLeaveMessage}
          discardRef={discardRef}
        />
      )}
      {route.name === "why" && <WhyPage key={`why-${epoch}`} />}
      {route.name === "verify" && <VerifyPage key={`verify-${epoch}`} />}
      {route.name === "notfound" && (
        <>
          <PageHead title="Page not found" focus>
            This address isn't a Blind Overlap page. Start a new check from the home screen.
          </PageHead>
          <section className="card">
            <a className="btn btn-primary" href="/">
              Go to start
            </a>
          </section>
        </>
      )}
    </Layout>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
