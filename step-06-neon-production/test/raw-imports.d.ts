// Type declarations for Vite's ?raw imports
declare module '*.ts?raw' {
  const content: string;
  export default content;
}
