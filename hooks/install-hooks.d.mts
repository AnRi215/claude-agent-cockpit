/** The exact status line command the installer writes for a port. */
export function statuslineCommand(port: number): string;
/** True only for a statusLine value in exactly the form the installer writes. */
export function isOurStatusline(value: unknown): boolean;
