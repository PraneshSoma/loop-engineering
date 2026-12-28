import { allProducts } from "./products.js";
export const search = (text) => allProducts().filter((p) => p.name.toLowerCase().includes(text.toLowerCase()));
