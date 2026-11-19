const path = require('node:path');
/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [path.join(__dirname, 'index.html'), path.join(__dirname, 'src/**/*.{ts,tsx}')],
  theme: {
    extend: {
      colors: {
        rsc: {
          50: '#eef4ff', 100: '#dbe6fe', 200: '#bfd3fe', 300: '#93b4fd', 400: '#608cfa',
          500: '#3b66f5', 600: '#2549ea', 700: '#1d38d1', 800: '#0b3d91', 900: '#0a2f6e', 950: '#071c44',
        },
      },
      fontFamily: { sans: ['"Noto Sans Thai"', '"Sarabun"', 'system-ui', 'sans-serif'] },
    },
  },
  plugins: [],
};
