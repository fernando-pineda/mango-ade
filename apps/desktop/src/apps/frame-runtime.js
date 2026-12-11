;(() => {
  const script = document.currentScript
  const token = script.dataset.mangoToken
  const boot = JSON.parse(script.dataset.mangoApp)
  script.remove()
  const pending = new Map()
  const themeListeners = new Set()
  const backendEventListeners = new Set()
  const backendStatusListeners = new Set()
  let nextId = 0
  const app = { slug: boot.slug, name: boot.name, place: boot.place, theme: boot.theme }
  const host = window.parent
  const post = (message) => {
    host.postMessage(Object.assign({ mango: 1, token }, message), "*")
  }
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      nextId += 1
      pending.set(nextId, { resolve, reject })
      post({ type: "call", id: nextId, method, params })
    })
  const applyTheme = (theme, tokens) => {
    const root = document.documentElement
    for (const [name, value] of Object.entries(tokens || {})) {
      if (name.startsWith("--mango-")) root.style.setProperty(name, value)
    }
    root.classList.toggle("dark", theme === "dark")
    root.style.colorScheme = theme
  }
  const notify = (listeners, ...args) => {
    for (const listener of listeners) {
      try {
        listener(...args)
      } catch (error) {
        console.error(error)
      }
    }
  }
  const subscribe = (listeners, listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  const encode = (value) => {
    const text = JSON.stringify(value)
    if (text === undefined) throw new TypeError("mango.storage.set needs a JSON value")
    return text
  }
  window.addEventListener("message", (event) => {
    const data = event.data
    if (event.source !== host || !data || data.mango !== 1 || data.token !== token) return
    if (data.type === "result") {
      const waiting = pending.get(data.id)
      if (!waiting) return
      pending.delete(data.id)
      if (data.ok) waiting.resolve(data.value)
      else waiting.reject(new Error(String(data.error)))
    } else if (data.type === "theme" && (data.theme === "light" || data.theme === "dark")) {
      app.theme = data.theme
      applyTheme(data.theme, data.tokens)
      notify(themeListeners, data.theme)
    } else if (data.type === "backend-event" && typeof data.event === "string" && typeof data.data === "string") {
      notify(backendEventListeners, data.event, JSON.parse(data.data))
    } else if (data.type === "backend-status" && data.status && typeof data.status === "object") {
      notify(backendStatusListeners, data.status)
    }
  })
  applyTheme(boot.theme)
  const mango = Object.freeze({
    app: Object.freeze({
      get slug() {
        return app.slug
      },
      get name() {
        return app.name
      },
      get place() {
        return app.place
      },
      get theme() {
        return app.theme
      },
    }),
    storage: Object.freeze({
      get: async (key) => {
        const raw = await call("storage.get", { key: String(key) })
        return raw === null || raw === undefined ? null : JSON.parse(raw)
      },
      set: async (key, value) => {
        await call("storage.set", { key: String(key), value: encode(value) })
      },
      delete: async (key) => {
        await call("storage.delete", { key: String(key) })
      },
      list: () => call("storage.list", {}),
    }),
    agent: Object.freeze({
      send: (text, options) =>
        call("agent.send", {
          text: String(text),
          botId: options && Number.isInteger(options.botId) ? options.botId : null,
        }),
    }),
    backend: Object.freeze({
      call: async (method, params) => {
        const raw = await call("backend.call", { method: String(method), params: JSON.stringify(params === undefined ? {} : params) })
        return JSON.parse(raw)
      },
      status: () => call("backend.status", {}),
      onEvent: (listener) => subscribe(backendEventListeners, listener),
      onStatus: (listener) => subscribe(backendStatusListeners, listener),
    }),
    theme: Object.freeze({
      get current() {
        return app.theme
      },
      onChange: (listener) => subscribe(themeListeners, listener),
    }),
  })
  Object.defineProperty(window, "mango", { value: mango, enumerable: true })
  post({ type: "ready" })
})()
