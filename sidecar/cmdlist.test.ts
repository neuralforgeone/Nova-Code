// Tests for commands that open an app or file on the user's desktop.

import { describe, expect, it } from "vitest";
import { opensDesktopApp } from "./cmdlist.ts";

describe("opensDesktopApp quoting", () => {
  it.each([
    `grep -n '"Open the Browser tab"\\|"Open the project map"\\|"project map"' src/i18n/*.ts`,
    `grep -n "reveal\\|open_in\\|explorer" src/lib.rs src/files.rs | head`,
    `echo "a; explorer ."`,
    `git commit -m "open | start x.html"`,
    `rg 'code|cursor|notepad' docs`,
    `echo "$(printf ')')"`,
    `echo \\(open a.pdf\\)`,
    `echo a\\; explorer .`,
  ])("does not split quoted or escaped text: %j", (cmd) => {
    expect(opensDesktopApp(cmd)).toBeNull();
  });

  it("does not read the words of an unclosed quote as commands", () => {
    expect(opensDesktopApp(`echo "abc; explorer .`)).toBeNull();
    expect(() => opensDesktopApp(`echo 'unclosed`)).not.toThrow();
  });

  it("still stops a program named inside quotes", () => {
    expect(opensDesktopApp(`start "index.html`)).not.toBeNull();
    expect(opensDesktopApp(`"C:/Program Files/x/code.exe" .`)).not.toBeNull();
    expect(opensDesktopApp(`'explorer' .`)).not.toBeNull();
    expect(opensDesktopApp(`ex""plorer .`)).not.toBeNull();
  });
});

describe("opensDesktopApp heredocs and here-strings", () => {
  it.each([
    "cat > x.mjs <<'EOF'\n[t(\"double click\"), t(\"open the file, or the whole map\")],\nEOF",
    "cat > x.mjs <<'EOF'\n\"open\" => browser::browser_open(app.clone(), s(\"url\"), b()).await,\nexplorer .\nEOF",
    "cat <<EOF\nstart a.pdf\nEOF",
    "cat <<\"EOF\"\nexplorer .\nEOF",
    "cat <<-EOF\n\texplorer .\n\tEOF",
    "cat <<A <<B\nopen a.pdf\nA\nstart b.pdf\nB",
    "cat <<'EOF' | tee x\nexplorer .\nEOF",
    "$x = @'\nexplorer .\n'@",
    "$x = @\"\nstart a.pdf\n\"@",
  ])("skips heredoc and here-string bodies: %j", (cmd) => {
    expect(opensDesktopApp(cmd)).toBeNull();
  });

  it("checks what follows the closing word", () => {
    expect(opensDesktopApp("cat <<'EOF'\nhello\nEOF\nexplorer .")).not.toBeNull();
  });

  it.each([
    "bash <<EOF\nexplorer .\nEOF",
    "sh <<'EOF'\nstart a.pdf\nEOF",
    "zsh <<EOF\nopen a.pdf\nEOF",
    "pwsh <<EOF\nii .\nEOF",
    "powershell <<'EOF'\nStart-Process a.html\nEOF",
    "cat <<EOF | bash\nexplorer .\nEOF",
  ])("checks a heredoc body that a shell runs: %j", (cmd) => {
    expect(opensDesktopApp(cmd)).not.toBeNull();
  });

  it("checks command substitutions that run inside an unquoted or here-string body", () => {
    expect(opensDesktopApp("cat <<EOF\n$(explorer .)\nEOF")).not.toBeNull();
    expect(opensDesktopApp("cat <<'EOF'\n$(explorer .)\nEOF")).toBeNull();
    expect(opensDesktopApp("$x = @\"\n$(explorer .)\n\"@")).not.toBeNull();
    expect(opensDesktopApp("$x = @'\n$(explorer .)\n'@")).toBeNull();
  });
});

describe("opensDesktopApp runs of a shell", () => {
  it.each([
    `bash -c "cd x && explorer ."`,
    `pwsh -Command "Start-Process report.html"`,
    `powershell -c 'ii .'`,
    `cmd /c "start index.html"`,
    `echo "$(explorer .)"`,
    `sh -lc 'open a.pdf'`,
  ])("checks the command text a shell is given: %j", (cmd) => {
    expect(opensDesktopApp(cmd)).not.toBeNull();
  });

  it.each([
    `bash -c "echo explorer"`,
    `pwsh -Command "Get-ChildItem"`,
    `powershell -c 'npm test'`,
    `cmd /c "echo start"`,
  ])("lets a shell run harmless text: %j", (cmd) => {
    expect(opensDesktopApp(cmd)).toBeNull();
  });
});

describe("opensDesktopApp keeps refusing", () => {
  it.each([
    "cd x && explorer .",
    "ls; code .",
    "npm run build && start dist/index.html",
    `"C:/Program Files/x/code.exe" .`,
    `'explorer' .`,
    `ex""plorer .`,
    "echo ok\nexplorer .",
    "start \"\" index.html",
  ])("stops %j", (cmd) => {
    expect(opensDesktopApp(cmd)).not.toBeNull();
  });
});
