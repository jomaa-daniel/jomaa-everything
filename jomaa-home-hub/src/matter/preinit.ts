// The controller reads its storage drivers during module initialization.
process.env["MATTER_STORAGE_DRIVER"] ??= "wal";
process.env["MATTER_STORAGE_BLOBDRIVER"] ??= "dir";
export {};
