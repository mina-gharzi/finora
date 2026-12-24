import type { AnchorHTMLAttributes } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ pathname: "/dashboard" }));

vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: AnchorHTMLAttributes<HTMLAnchorElement> & { href?: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import { AppShell } from "@/components/layout/app-shell";

afterEach(() => {
  nav.pathname = "/dashboard";
  cleanup();
});

function sidebar(): HTMLElement | null {
  return document.querySelector("aside");
}

describe("AppShell", () => {
  it("exposes the skip link, banner and main landmarks", () => {
    render(
      <AppShell>
        <p>page body</p>
      </AppShell>,
    );

    const skip = screen.getByRole("link", { name: "پرش به محتوای اصلی" });
    expect(skip.getAttribute("href")).toBe("#main-content");

    expect(screen.getByRole("banner")).toBeTruthy();

    const main = screen.getByRole("main");
    expect(main.getAttribute("id")).toBe("main-content");
    expect(main.textContent).toContain("page body");

    expect(screen.getByRole("banner").textContent).toContain("فینورا");
    expect(screen.getByText("نسخه 0.1.0")).toBeTruthy();
  });

  it("marks the current destination and links every destination", () => {
    render(<AppShell>content</AppShell>);

    const aside = sidebar();
    expect(aside).not.toBeNull();
    if (!aside) return;

    expect(aside.querySelectorAll("a")).toHaveLength(7);

    const current = screen.getByRole("link", { name: "داشبورد" });
    expect(current.getAttribute("aria-current")).toBe("page");
    expect(current.getAttribute("href")).toBe("/dashboard");

    const transactions = screen.getByRole("link", { name: "تراکنش‌ها" });
    expect(transactions.getAttribute("href")).toBe("/transactions");

    const accounts = screen.getByRole("link", { name: "حساب‌ها" });
    expect(accounts.getAttribute("href")).toBe("/accounts");

    const categories = screen.getByRole("link", { name: "دسته‌بندی‌ها" });
    expect(categories.getAttribute("href")).toBe("/categories");

    const budgets = screen.getByRole("link", { name: "بودجه‌ها" });
    expect(budgets.getAttribute("href")).toBe("/budgets");

    const reports = screen.getByRole("link", { name: "گزارش‌ها" });
    expect(reports.getAttribute("href")).toBe("/reports");

    const settings = screen.getByRole("link", { name: "تنظیمات" });
    expect(settings.getAttribute("href")).toBe("/settings");

    // Every destination is now navigable; no disabled placeholder remains.
    expect(aside.querySelectorAll('[aria-disabled="true"]')).toHaveLength(0);
    expect(aside.querySelectorAll("li")).toHaveLength(7);
    expect(aside.textContent).not.toContain("به‌زودی");
  });

  it("keeps a destination active on its nested routes", () => {
    nav.pathname = "/transactions/new";
    render(<AppShell>content</AppShell>);

    const transactions = screen.getByRole("link", { name: "تراکنش‌ها" });
    expect(transactions.getAttribute("aria-current")).toBe("page");

    const dashboard = screen.getByRole("link", { name: "داشبورد" });
    expect(dashboard.getAttribute("aria-current")).toBeNull();
  });

  it("renders no disabled placeholders now that every destination exists", () => {
    render(<AppShell>content</AppShell>);

    const aside = sidebar();
    if (!aside) return;

    expect(aside.querySelectorAll('[aria-disabled="true"]')).toHaveLength(0);
  });

  it("opens and closes the mobile navigation panel", () => {
    render(<AppShell>content</AppShell>);

    const panel = document.getElementById("mobile-nav");
    expect(panel).not.toBeNull();
    if (!panel) return;

    expect(panel.hasAttribute("hidden")).toBe(true);
    expect(screen.getAllByRole("navigation")).toHaveLength(1);

    const opener = screen.getByRole("button", { name: "باز کردن منو" });
    expect(opener.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(opener);

    expect(panel.hasAttribute("hidden")).toBe(false);
    expect(opener.getAttribute("aria-expanded")).toBe("true");
    expect(opener.getAttribute("aria-controls")).toBe("mobile-nav");
    expect(screen.getAllByRole("navigation")).toHaveLength(2);

    fireEvent.keyDown(document, { key: "Escape" });

    expect(panel.hasAttribute("hidden")).toBe(true);
    expect(opener.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("button", { name: "باز کردن منو" })).toBeTruthy();
  });

  it("closes the mobile navigation only when a link is activated", () => {
    render(<AppShell>content</AppShell>);

    fireEvent.click(screen.getByRole("button", { name: "باز کردن منو" }));
    const panel = document.getElementById("mobile-nav");
    expect(panel?.hasAttribute("hidden")).toBe(false);

    fireEvent.click(panel!);
    expect(panel?.hasAttribute("hidden")).toBe(false);

    const link = screen
      .getAllByRole("link", { name: "داشبورد" })
      .find((candidate) => panel?.contains(candidate));
    expect(link).toBeTruthy();
    link!.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(link!);
    expect(panel?.hasAttribute("hidden")).toBe(true);
  });

  it("keeps the desktop sidebar hidden from mobile navigation", () => {
    render(<AppShell>content</AppShell>);

    const aside = sidebar();
    expect(aside?.className).toContain("lg:flex");
    expect(aside?.className).toContain("hidden");
  });
});
