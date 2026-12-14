globalThis.M = (() => {
  const SELECTOR = [
    "a[href]", "button", "input:not([type=hidden])", "select", "textarea", "summary", "h1", "h2", "h3",
    "[contenteditable='']", "[contenteditable=true]", "[tabindex]:not([tabindex='-1'])",
    ...["button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio",
      "option", "combobox", "textbox", "searchbox", "slider", "spinbutton", "treeitem"].map((role) => "[role=" + role + "]"),
  ].join(",");
  const TEXT_TYPES = new Set(["", "text", "search", "email", "url", "tel", "password", "number"]);
  const VALUE_TYPES = new Set(["date", "time", "datetime-local", "month", "week", "color", "range"]);
  const INPUT_ROLES = { checkbox: "checkbox", radio: "radio", range: "slider", number: "spinbutton", search: "searchbox",
    button: "button", submit: "button", reset: "button", image: "button", file: "file" };
  const MAX_NAME = 80;
  const MAX_VALUE = 60;
  const MAX_TEXT = 4000;
  const refs = new Map();
  const ids = new WeakMap();
  let next = 0;

  const clean = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
  const cut = (text, max) => (text.length > max ? text.slice(0, max - 1) + "…" : text);
  const refOf = (element) => {
    let ref = ids.get(element);
    if (!ref) {
      ref = "e" + ++next;
      ids.set(element, ref);
    }
    refs.set(ref, new WeakRef(element));
    return ref;
  };
  const find = (ref) => {
    const element = refs.get(ref)?.deref();
    if (!element || !element.isConnected) throw new Error(ref + " is not on the page; take a fresh browser_snapshot");
    return element;
  };
  const collect = (root, out) => {
    for (const element of root.querySelectorAll(SELECTOR)) out.push(element);
    for (const host of root.querySelectorAll("*")) if (host.shadowRoot) collect(host.shadowRoot, out);
    return out;
  };
  const roleOf = (element) => {
    const explicit = element.getAttribute("role");
    if (explicit) return explicit.split(" ")[0];
    const tag = element.localName;
    if (tag === "a") return "link";
    if (tag === "button" || tag === "summary") return "button";
    if (tag === "select") return element.multiple ? "listbox" : "combobox";
    if (tag === "textarea") return "textbox";
    if (tag === "input") return INPUT_ROLES[element.type] ?? "textbox";
    if (/^h[1-6]$/.test(tag)) return "heading";
    if (element.isContentEditable) return "textbox";
    return tag;
  };
  const labelText = (label) => {
    const copy = label.cloneNode(true);
    for (const control of copy.querySelectorAll("select,textarea,input,button,[contenteditable]")) control.remove();
    return copy.textContent;
  };
  const isField = (element) => element.localName === "input" || element.localName === "textarea" || element.localName === "select";
  const nameOf = (element) => {
    const labelledBy = element.getAttribute("aria-labelledby");
    if (labelledBy) {
      const root = element.getRootNode();
      const text = clean(labelledBy.split(/\s+/).map((id) => (root.getElementById?.(id) ?? document.getElementById(id))?.textContent).join(" "));
      if (text) return text;
    }
    const aria = clean(element.getAttribute("aria-label"));
    if (aria) return aria;
    if (element.labels?.length) {
      const text = clean([...element.labels].map(labelText).join(" "));
      if (text) return text;
    }
    if (element.localName === "input" && ["button", "submit", "reset"].includes(element.type)) return clean(element.value);
    if (!isField(element)) {
      const text = clean(element.innerText || element.textContent);
      if (text) return text;
      const image = element.querySelector("img[alt],svg title");
      const alt = clean(image?.getAttribute("alt") ?? image?.textContent);
      if (alt) return alt;
    }
    return clean(element.getAttribute("placeholder") || element.getAttribute("title") || element.getAttribute("alt") || element.getAttribute("name"));
  };
  const valueOf = (element) => {
    if (element.localName === "select") return clean([...element.selectedOptions].map((option) => option.text).join(", "));
    if (element.localName === "input" && (element.type === "checkbox" || element.type === "radio")) return null;
    if (element.localName === "input" && element.type === "password") return element.value ? "••••" : "";
    if (isField(element)) return element.value;
    if (element.isContentEditable) return clean(element.innerText);
    return null;
  };
  const describe = (element) => {
    if (!element) return "nothing";
    const name = cut(clean(element.innerText || element.getAttribute("aria-label") || ""), 40);
    return element.localName + (element.id ? "#" + element.id : "") + (name ? ' "' + name + '"' : "");
  };
  const visible = (element) => {
    if (!element || !element.isConnected) return false;
    const rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    const style = getComputedStyle(element);
    return style.visibility !== "hidden" && style.display !== "none";
  };
  const deepAt = (x, y) => {
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  };
  const reaches = (element, hit) => {
    for (let node = hit; node; node = node.parentNode ?? node.host) if (node === element) return true;
    return [...(element.labels ?? [])].some((label) => label.contains(hit));
  };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const inView = (rect) => rect.top >= 0 && rect.left >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth;
  const reveal = (element) => {
    if (!inView(element.getBoundingClientRect())) element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  };
  const ready = async (ref, timeout, check) => {
    const until = performance.now() + timeout;
    for (;;) {
      try {
        return check(find(ref));
      } catch (error) {
        if (performance.now() >= until) throw error;
      }
      await sleep(16);
    }
  };
  const settleFor = (quiet, max) =>
    new Promise((resolve) => {
      const start = performance.now();
      let timer;
      const finish = () => {
        observer.disconnect();
        clearTimeout(timer);
        clearTimeout(cap);
        resolve(Math.round(performance.now() - start));
      };
      const observer = new MutationObserver(() => {
        clearTimeout(timer);
        timer = setTimeout(finish, quiet);
      });
      observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
      timer = setTimeout(finish, quiet);
      const cap = setTimeout(finish, max);
    });

  return {
    snapshot(limit) {
      const height = innerHeight;
      const width = innerWidth;
      const items = [];
      let above = 0;
      let below = 0;
      for (const element of collect(document, [])) {
        const rect = element.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1) continue;
        if (rect.bottom <= 0) {
          above++;
          continue;
        }
        if (rect.top >= height) {
          below++;
          continue;
        }
        if (rect.right <= 0 || rect.left >= width) continue;
        const style = getComputedStyle(element);
        if (style.visibility === "hidden" || style.display === "none") continue;
        const role = roleOf(element);
        const item = { ref: refOf(element), role, name: cut(nameOf(element), MAX_NAME), top: rect.top, left: rect.left };
        const value = valueOf(element);
        if (value) item.value = cut(value, MAX_VALUE);
        if (element.localName === "input" && element.type && !TEXT_TYPES.has(element.type) && !(element.type in INPUT_ROLES)) item.type = element.type;
        if (element.localName === "input" && element.type === "password") item.type = "password";
        const checked = element.localName === "input" && (element.type === "checkbox" || element.type === "radio")
          ? element.checked
          : element.getAttribute("aria-checked") === "true" || element.getAttribute("aria-selected") === "true" || element.getAttribute("aria-pressed") === "true";
        if (checked) item.checked = true;
        const expanded = element.getAttribute("aria-expanded");
        if (expanded) item.expanded = expanded === "true";
        if (element.disabled || element.getAttribute("aria-disabled") === "true") item.disabled = true;
        if (element.required) item.required = true;
        if (element === document.activeElement || element.matches(":focus")) item.focused = true;
        if (role === "heading") item.level = Number(element.localName.slice(1)) || Number(element.getAttribute("aria-level")) || undefined;
        items.push(item);
      }
      items.sort((a, b) => Math.round(a.top / 8) - Math.round(b.top / 8) || a.left - b.left);
      for (const ref of refs.keys()) if (!refs.get(ref).deref()?.isConnected) refs.delete(ref);
      return {
        url: location.href,
        title: document.title,
        visible: document.visibilityState === "visible",
        scroll: Math.round(scrollY),
        height: Math.round(document.documentElement.scrollHeight),
        viewport: [width, height],
        above,
        below,
        items: items.slice(0, limit).map(({ top, left, ...item }) => item),
        hidden: Math.max(0, items.length - limit),
        next,
      };
    },
    visible() {
      return document.visibilityState === "visible";
    },
    async point(ref, timeout) {
      return ready(ref, timeout, (element) => {
        if (element.disabled || element.getAttribute("aria-disabled") === "true") throw new Error(ref + " is disabled");
        reveal(element);
        const rect = element.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1) throw new Error(ref + " is not visible");
        const x = Math.min(Math.max(rect.left + rect.width / 2, 0), innerWidth - 1);
        const y = Math.min(Math.max(rect.top + rect.height / 2, 0), innerHeight - 1);
        const hit = deepAt(x, y);
        if (!reaches(element, hit)) throw new Error(ref + " is covered by " + describe(hit));
        return [Math.round(x), Math.round(y), innerWidth, innerHeight];
      });
    },
    async focus(ref, timeout) {
      return ready(ref, timeout, (element) => {
        if (element.disabled || element.readOnly) throw new Error(ref + " is " + (element.disabled ? "disabled" : "read-only"));
        reveal(element);
        element.focus();
        const active = element.getRootNode().activeElement;
        if (active !== element && !element.contains(active)) throw new Error(ref + " does not take focus");
        return true;
      });
    },
    async clear(ref, timeout) {
      await this.focus(ref, timeout);
      const element = find(ref);
      if (element.isContentEditable) {
        const range = document.createRange();
        range.selectNodeContents(element);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        return "text";
      }
      if (element.localName === "input" && VALUE_TYPES.has(element.type)) return "value";
      if (element.localName === "textarea" || (element.localName === "input" && TEXT_TYPES.has(element.type))) {
        element.select();
        return "text";
      }
      throw new Error(ref + " is a " + roleOf(element) + "; fill works on text fields, use click or select");
    },
    setValue(ref, value) {
      const element = find(ref);
      element.value = value;
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
      return element.value;
    },
    choose(ref, value) {
      const element = find(ref);
      if (element.localName !== "select") throw new Error(ref + " is a " + roleOf(element) + ", not a select; click it and then the option");
      if (element.disabled) throw new Error(ref + " is disabled");
      const wanted = clean(value).toLowerCase();
      const options = [...element.options];
      const option = options.find((candidate) => candidate.value === value)
        ?? options.find((candidate) => clean(candidate.label || candidate.text).toLowerCase() === wanted)
        ?? options.find((candidate) => clean(candidate.label || candidate.text).toLowerCase().includes(wanted));
      if (!option) throw new Error(ref + " has no option " + JSON.stringify(value) + "; options: " + options.slice(0, 20).map((candidate) => clean(candidate.text)).join(", "));
      element.focus();
      element.value = option.value;
      option.selected = true;
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
      return clean(option.text);
    },
    async center(ref, timeout) {
      return ready(ref, timeout, (element) => {
        reveal(element);
        const rect = element.getBoundingClientRect();
        return [Math.round(Math.min(Math.max(rect.left + rect.width / 2, 0), innerWidth - 1)), Math.round(Math.min(Math.max(rect.top + rect.height / 2, 0), innerHeight - 1)), innerWidth, innerHeight];
      });
    },
    viewport() {
      return [Math.round(innerWidth / 2), Math.round(innerHeight / 2), innerWidth, innerHeight];
    },
    loaded(state, timeout) {
      const done = () => (state === "complete" ? document.readyState === "complete" : document.readyState !== "loading");
      if (done()) return true;
      return new Promise((resolve) => {
        const finish = () => {
          if (!done()) return;
          document.removeEventListener("readystatechange", finish);
          clearTimeout(timer);
          resolve(true);
        };
        document.addEventListener("readystatechange", finish);
        const timer = setTimeout(() => {
          document.removeEventListener("readystatechange", finish);
          resolve(false);
        }, timeout);
      });
    },
    scoreFocus() {
      return (document.hasFocus() ? 2 : 0) + (document.visibilityState === "visible" ? 1 : 0);
    },
    async wait(kind, arg, timeout) {
      if (kind === "idle") {
        await settleFor(100, timeout);
        return true;
      }
      const check = {
        text: () => (document.body?.innerText ?? "").includes(arg),
        selector: () => visible(document.querySelector(arg)),
        gone: () => !visible(refs.get(arg)?.deref()),
      }[kind];
      if (check()) return true;
      return new Promise((resolve, reject) => {
        let scheduled = false;
        const done = (ok) => {
          observer.disconnect();
          clearTimeout(timer);
          if (ok) resolve(true);
          else reject(new Error("timed out after " + timeout + " ms waiting for " + (kind === "gone" ? arg + " to go away" : kind + " " + JSON.stringify(arg))));
        };
        const observer = new MutationObserver(() => {
          if (scheduled) return;
          scheduled = true;
          setTimeout(() => {
            scheduled = false;
            if (check()) done(true);
          }, 10);
        });
        observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
        const timer = setTimeout(() => done(check()), timeout);
      });
    },
    settle(quiet, max) {
      return settleFor(quiet, max);
    },
    extract(ref, selector) {
      const element = ref ? find(ref) : selector ? document.querySelector(selector) : document.body;
      if (!element) throw new Error("nothing matches " + JSON.stringify(selector));
      const text = isField(element) ? valueOf(element) ?? "" : element.innerText ?? element.textContent ?? "";
      return cut(text.replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim(), MAX_TEXT);
    },
  };
})();
true
