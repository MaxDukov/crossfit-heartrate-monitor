import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";

/**
 * Управление с BT-пульта ТВ (kiosk):
 * - кнопка «Домой» пульта (KEY_HOMEPAGE → key="BrowserHome") — экран WoD,
 *   вкладка «Быстрый выбор»;
 * - кнопка Back (KEY_BACK → key="BrowserBack") — возврат на Монитор.
 * Клавиатурные Home/End не перехватываются — только Browser*-коды пульта.
 */
export function useRemoteNav() {
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "BrowserHome") {
        e.preventDefault();
        navigate("/wod?tab=quick");
      } else if (e.key === "BrowserBack") {
        e.preventDefault();
        if (location.pathname !== "/") navigate("/");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, location.pathname]);
}
