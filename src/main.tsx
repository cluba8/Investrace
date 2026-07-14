import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createRootRoute, createRoute, createRouter } from "@tanstack/react-router";
import { AppShell, Dashboard, DecisionDetailPage, DecisionFormPage, PortfolioPage } from "./ui";
import "./styles.css";

const rootRoute = createRootRoute({ component: AppShell });
const dashboardRoute = createRoute({ getParentRoute: () => rootRoute, path: "/", component: Dashboard });
const portfolioRoute = createRoute({ getParentRoute: () => rootRoute, path: "/portfolio", component: PortfolioPage });
const newDecisionRoute = createRoute({ getParentRoute: () => rootRoute, path: "/decisions/new", component: DecisionFormPage });
const decisionRoute = createRoute({ getParentRoute: () => rootRoute, path: "/decisions/$decisionId", component: DecisionDetailPage });
const routeTree = rootRoute.addChildren([dashboardRoute, portfolioRoute, newDecisionRoute, decisionRoute]);
const router = createRouter({ routeTree });
declare module "@tanstack/react-router" { interface Register { router: typeof router } }

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, retry: 1 } } });
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode><QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider></React.StrictMode>,
);
