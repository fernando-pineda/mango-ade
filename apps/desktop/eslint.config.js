import js from "@eslint/js"
import reactHooks from "eslint-plugin-react-hooks"
import globals from "globals"
import tseslint from "typescript-eslint"

const bannedImports = {
  "no-restricted-imports": [
    "error",
    {
      paths: [{ name: "lucide-react", message: "Icons come from Rift DS (Icon)." }],
      patterns: [{ group: ["@hugeicons/*", "lucide-react/*"], message: "Icons come from Rift DS (Icon)." }],
    },
  ],
}

export default tseslint.config(
  { ignores: ["dist", "src-tauri"] },
  {
    files: ["**/*.{ts,tsx,js}"],
    languageOptions: { globals: globals.browser, parser: tseslint.parser },
    rules: bannedImports,
  },
  {
    files: ["**/*.{ts,tsx}"],
    extends: [js.configs.recommended, tseslint.configs.strictTypeChecked, reactHooks.configs.flat.recommended],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: { ...bannedImports, "react-hooks/incompatible-library": "off" },
  },
)
