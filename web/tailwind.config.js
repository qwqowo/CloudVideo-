/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        obsidian: {
          void: '#070709',
          surface: '#101014',
          raised: '#17171E',
        },
        ink: {
          primary: '#F5F5F7',
          secondary: '#A1A1AA',
          muted: '#8E8E98',
        },
      },
    },
  },
  plugins: [],
};
