import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { once } from "node:events";

export async function openEdgeLogin() {
  const folders = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA];
  const executable = folders.filter(Boolean)
    .map(folder => join(folder, "Microsoft", "Edge", "Application", "msedge.exe"))
    .find(path => existsSync(path));
  if (!executable) throw Object.assign(new Error("Microsoft Edge не найден."), { code: "EDGE_NOT_FOUND" });

  const child = spawn(executable, ["--new-window", "https://visa.vfsglobal.com/rus/ru/fra/login"], {
    detached: true, stdio: "ignore", windowsHide: false,
  });
  await once(child, "spawn");
  child.unref();
}
