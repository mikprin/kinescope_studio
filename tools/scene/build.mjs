// Собирает src/ + three + elkjs в один IIFE-файл: страница грузится по file://, ES-модули там не работают.
import { build } from "esbuild";
await build({ entryPoints: ["src/main.js"], bundle: true, format: "iife", outfile: "dist/scene.js", target: "chrome120", logLevel: "warning" });
