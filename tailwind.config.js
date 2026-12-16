/** Tailwind is compiled to public/styles.css so the app works fully offline (no CDN). */
module.exports = {
  content: ['./public/index.html'],
  theme: { extend: {} },
  plugins: []
};
