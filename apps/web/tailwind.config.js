/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          pink:   '#F25C93',
          green:  '#3DBE94',
          blue:   '#5B9CF2',
          yellow: '#F5B800',
          purple: '#8B6FE0',
          orange: '#F5894A',
        },
        surface: {
          base:  '#FBF8F4',
          card:  '#FFFFFF',
          muted: '#F3EFE9',
        },
        text: {
          primary:   '#1A1614',
          secondary: '#6B6560',
          muted:     '#9C9590',
        },
        border: '#E8E2DA',
      },
      fontFamily: {
        sans: ['"Inter"', 'system-ui', '-apple-system', 'sans-serif'],
        display: ['"Cal Sans"', '"Inter"', 'system-ui', 'sans-serif'],
      },
      borderRadius: {
        xl: '1rem',
        '2xl': '1.25rem',
        '3xl': '1.5rem',
      },
      boxShadow: {
        card: '0 1px 4px 0 rgba(0,0,0,.04), 0 4px 20px 0 rgba(0,0,0,.06)',
        'card-hover': '0 4px 8px 0 rgba(0,0,0,.06), 0 12px 32px 0 rgba(0,0,0,.10)',
        glow: '0 0 24px rgba(242,92,147,.25)',
      },
      animation: {
        'fade-in': 'fadeIn .3s ease both',
        'slide-up': 'slideUp .35s cubic-bezier(.16,1,.3,1) both',
        'spin-slow': 'spin 3s linear infinite',
        pulse: 'pulse 2s cubic-bezier(.4,0,.6,1) infinite',
      },
      keyframes: {
        fadeIn:  { from: { opacity: '0' }, to: { opacity: '1' } },
        slideUp: { from: { opacity: '0', transform: 'translateY(12px)' }, to: { opacity: '1', transform: 'translateY(0)' } },
      },
    },
  },
  plugins: [],
};
