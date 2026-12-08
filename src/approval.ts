import { execFile } from "node:child_process";
import { platform } from "node:os";

export type Approver = (message: string) => Promise<boolean>;

// Independent OS dialog: MCP tools cannot approve their own requests.
export const localApproval: Approver = async (message) => {
  let executable: string;
  let args: string[];
  if (platform() === "linux") {
    executable = "zenity";
    args = ["--question", "--no-markup", "--title=Intermarché : confirmation locale",
      "--text=" + message, "--ok-label=Autoriser", "--cancel-label=Refuser", "--default-cancel"];
  } else if (platform() === "darwin") {
    executable = "/usr/bin/osascript";
    args = ["-e", 'on run argv', '-e',
      'display dialog (item 1 of argv) with title "Intermarché : confirmation locale" buttons {"Refuser", "Autoriser"} default button "Refuser" cancel button "Refuser"',
      '-e', 'end run', '--', message];
  } else {
    return false;
  }
  return new Promise<boolean>((resolve) => {
    execFile(executable, args, { timeout: 60000, maxBuffer: 1024, windowsHide: true },
      (error) => resolve(!error));
  });
};
