import { Navigate } from "react-router-dom";
import { useAuth } from "../hooks/useAuth";
import { getRoleKind, savePendingDestination } from "../utils/auth.utils";
import { EPORTAL_LOGIN_URL } from "../config/api";

export function RequireAuth({ children }) {
  const { token } = useAuth();
  if (!token) {
    savePendingDestination();
    window.location.replace(EPORTAL_LOGIN_URL);
    return null;
  }
  return children;
}

export function RequireRole({ allow = [], children }) {
  const { token, role } = useAuth();
  if (!token) {
    savePendingDestination();
    window.location.replace(EPORTAL_LOGIN_URL);
    return null;
  }

  const roleKind = getRoleKind(role);
  if (!allow.includes(roleKind)) {
    if (roleKind === "admin") return <Navigate to="/admin" replace />;
    if (roleKind === "student")
      return <Navigate to="/student-dashboard" replace />;
    if (roleKind === "lecturer") return <Navigate to="/dashboard" replace />;
    return <Navigate to="/" replace />;
  }

  return children;
}
