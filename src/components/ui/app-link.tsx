import * as React from "react";
import { Link, useInRouterContext, type LinkProps } from "react-router";

/**
 * Router-sicherer Navigations-Link: rendert innerhalb von `<Router>` ein
 * reguläres React-Router-`<Link>` und fällt in isolierten Komponententests ohne
 * Router auf ein Hash-`<a>` zurück.
 */
export const AppLink = React.forwardRef<HTMLAnchorElement, LinkProps>(function AppLink({ to, ...props }, ref) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return <Link ref={ref} to={to} {...props} />;
  }
  const href = typeof to === "string" ? `#${to}` : "#";
  return <a ref={ref} href={href} {...props} />;
});
