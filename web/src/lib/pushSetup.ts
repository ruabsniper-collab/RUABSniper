type Setup = "saving" | "expired" | "disabled";
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const key = "ruab.push-setup.v1";

// Permission and a local subscription can outlive a failed server save.
// Remember only the setup state, never the endpoint or encryption keys.
export function createPushSetup(storage: () => Store) {
  let memory: Setup | null = null;
  let unsaved = false;
  function read() {
    // A full or read-only store can still return the previous value.
    if (unsaved) return memory;
    try {
      const value = storage().getItem(key);
      return value === "saving" || value === "expired" || value === "disabled" ? value : null;
    } catch { return memory; }
  }
  function set(value: Setup | null) {
    memory = value;
    try {
      if (value) storage().setItem(key, value);
      else storage().removeItem(key);
      unsaved = false;
    } catch { unsaved = true; }
  }
  return {
    set,
    needsRepair() { const step = read(); return step === "saving" || step === "expired"; },
    shouldRotate() { return read() === "expired"; },
    optedOut() { return read() === "disabled"; },
  };
}
