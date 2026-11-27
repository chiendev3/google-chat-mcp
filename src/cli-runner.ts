// Shared entry wrapper for the gchat-* CLIs: print the error message (no stack) and exit non-zero.
export function runCli(main: () => Promise<void>): void {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
