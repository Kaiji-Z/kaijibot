// @vitest-environment-options {"url": "http://127.0.0.1:5174/system?section=users"}
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../../i18n/index.ts";
import { StoresProvider } from "../../../state/stores-context.tsx";
import { createAppStores, type AppStores } from "../../../state/stores.ts";
import { SystemRig, type Responder } from "../../../test-fixtures/system-rig.tsx";
import { UsersSection } from "./UsersSection.tsx";

// 系统 › 用户 (2027-01-01, the 系统 page review, the operator's pick): who uses this KaijiBot.
// The entrance and the top bar menu list, add and switch; the acts they leave out — rename and
// remove — live here, with the default name never offered a removal.

type UiUser = { id: string; name: string; legacy?: boolean };
const OPERATOR: UiUser = { id: "operator", name: "Operator", legacy: true };
const KAIJI: UiUser = { id: "kaiji", name: "Kaiji" };

let rig: SystemRig;
let stores: AppStores;

function sectionState(users: UiUser[], current: UiUser | null) {
  return { users, current, loaded: true, unsupported: current === null, error: null, rev: 0 };
}

function renderSection() {
  return render(
    <StoresProvider value={stores}>
      <UsersSection />
    </StoresProvider>,
  );
}

beforeEach(async () => {
  await i18n.setLocale("en");
  stores = createAppStores();
});

afterEach(() => {
  cleanup();
  rig?.stop();
});

describe("UsersSection", () => {
  it("lists the registry, marks the name in use and the default, and says what is each name's own", async () => {
    rig = await SystemRig.start({ "ui.users.list": () => ({ users: [OPERATOR, KAIJI] }) });
    stores.uiUser.setState(sectionState([OPERATOR, KAIJI], KAIJI));
    renderSection();
    await rig.settle();
    expect(screen.getByTestId("system-users")).toBeTruthy();
    const kaiji = screen.getByTestId("system-users-kaiji");
    expect(kaiji.textContent).toContain("Kaiji");
    expect(kaiji.textContent).toContain(i18n.t("system.users.inUse"));
    const operator = screen.getByTestId("system-users-operator");
    expect(operator.textContent).toContain(i18n.t("system.users.default"));
    // The default name cannot be removed; any other can.
    expect(within(operator).queryByTestId("system-users-remove-operator")).toBeNull();
    expect(within(kaiji).getByTestId("system-users-remove-kaiji")).toBeTruthy();
    // A name not in use can be switched to from here.
    expect(within(operator).getByTestId("system-users-use-operator")).toBeTruthy();
    expect(within(kaiji).queryByTestId("system-users-use-kaiji")).toBeNull();
    // What a name owns and what everyone shares, said in so many words.
    expect(screen.getByTestId("system-users-scope").textContent).toContain(
      i18n.t("system.users.scope"),
    );
    // The add form of the entrance and the menu, under its own test ids.
    expect(screen.getByTestId("system-users-add-form")).toBeTruthy();
  });

  it("renames a name in place: the id stays and the registry follows", async () => {
    let users: UiUser[] = [OPERATOR, KAIJI];
    const rename: Responder = (params) => {
      users = users.map((user) =>
        user.id === params?.id ? { ...user, name: String(params?.name) } : user,
      );
      return { user: users.find((user) => user.id === params?.id), users };
    };
    rig = await SystemRig.start({ "ui.users.list": () => ({ users }), "ui.users.rename": rename });
    stores.uiUser.setState(sectionState([OPERATOR, KAIJI], KAIJI));
    renderSection();
    await rig.settle();
    fireEvent.click(screen.getByTestId("system-users-rename-operator"));
    fireEvent.change(screen.getByTestId("system-users-rename-name"), { target: { value: "Ada" } });
    fireEvent.click(screen.getByTestId("system-users-rename-save"));
    await rig.settle();
    expect(rig.frames("ui.users.rename")[0]?.params).toEqual({ id: "operator", name: "Ada" });
    await waitFor(() => {
      expect(stores.uiUser.getState().users.find((user) => user.id === "operator")?.name).toBe(
        "Ada",
      );
    });
    expect(screen.getByTestId("system-users-operator").textContent).toContain("Ada");
    // The form is gone again.
    expect(screen.queryByTestId("system-users-rename-name")).toBeNull();
  });

  it("a rename of the name in use updates the one the rest of the app reads", async () => {
    let users: UiUser[] = [OPERATOR, KAIJI];
    rig = await SystemRig.start({
      "ui.users.list": () => ({ users }),
      "ui.users.rename": (params) => {
        users = users.map((user) =>
          user.id === params?.id ? { ...user, name: String(params?.name) } : user,
        );
        return { user: users.find((user) => user.id === params?.id), users };
      },
    });
    stores.uiUser.setState(sectionState([OPERATOR, KAIJI], KAIJI));
    renderSection();
    await rig.settle();
    fireEvent.click(screen.getByTestId("system-users-rename-kaiji"));
    fireEvent.change(screen.getByTestId("system-users-rename-name"), { target: { value: "Rin" } });
    fireEvent.click(screen.getByTestId("system-users-rename-save"));
    await rig.settle();
    expect(stores.uiUser.getState().current).toEqual({ id: "kaiji", name: "Rin" });
  });

  it("removes a name only after a confirm, and says what stays behind", async () => {
    let users: UiUser[] = [OPERATOR, KAIJI];
    rig = await SystemRig.start({
      "ui.users.list": () => ({ users }),
      "ui.users.remove": (params) => {
        users = users.filter((user) => user.id !== params?.id);
        return { users };
      },
    });
    stores.uiUser.setState(sectionState([OPERATOR, KAIJI], OPERATOR));
    renderSection();
    await rig.settle();
    // Nothing is asked until the key is pressed.
    expect(rig.frames("ui.users.remove")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("system-users-remove-kaiji"));
    const confirm = screen.getByTestId("system-users-confirm");
    expect(confirm.textContent).toContain("Kaiji");
    expect(confirm.textContent).toContain(i18n.t("system.users.removeStays"));
    expect(rig.frames("ui.users.remove")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("system-users-confirm-remove"));
    await rig.settle();
    expect(rig.frames("ui.users.remove")[0]?.params).toEqual({ id: "kaiji" });
    await waitFor(() => {
      expect(screen.queryByTestId("system-users-kaiji")).toBeNull();
    });
  });

  it("with multi-user off it says so instead of a list", async () => {
    rig = await SystemRig.start({});
    stores.uiUser.setState({
      users: [],
      current: null,
      loaded: true,
      unsupported: true,
      error: null,
      rev: 0,
    });
    renderSection();
    await rig.settle();
    expect(screen.getByTestId("system-users-off").textContent).toContain(
      i18n.t("system.users.off"),
    );
    expect(screen.queryByTestId("system-users-add-form")).toBeNull();
  });

  it("a refused list is said in the reader's words, with a retry", async () => {
    let refuse = true;
    rig = await SystemRig.start({
      "ui.users.list": () => {
        if (refuse) {
          throw new Error("registry unreadable");
        }
        return { users: [OPERATOR] };
      },
    });
    stores.uiUser.setState({
      users: [],
      current: OPERATOR,
      loaded: false,
      unsupported: false,
      error: null,
      rev: 0,
    });
    renderSection();
    await rig.settle();
    const note = screen.getByTestId("system-users-error");
    expect(note.textContent).toContain(
      i18n.t("system.users.listFailed", { error: "registry unreadable" }),
    );
    refuse = false;
    fireEvent.click(screen.getByTestId("system-users-retry"));
    await rig.settle();
    await waitFor(() => {
      expect(screen.queryByTestId("system-users-error")).toBeNull();
    });
    expect(screen.getByTestId("system-users-operator").textContent).toContain("Operator");
  });
});
