/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  darkMode: "class",
  theme: {
    extend: {
      fontFamily: {
        mono: [
          '"SF Mono"',
          '"JetBrains Mono"',
          '"Cascadia Mono"',
          '"PingFang SC"',
          '"Microsoft YaHei UI"',
          "monospace",
        ],
        sans: [
          '"SF Pro Text"',
          '"PingFang SC"',
          '"Microsoft YaHei UI"',
          "system-ui",
          "-apple-system",
          "sans-serif",
        ],
      },
    },
  },
  plugins: [],
};
