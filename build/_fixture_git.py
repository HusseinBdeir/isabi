"""Only for new disposable repositories created by offline verification scripts."""
import os
from pathlib import Path


def fixture_command(command, root=None):
    # Refuse before even a bare init when invoked inside a hook of a real checkout.
    for key in ("GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY",
                "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE", "GIT_PREFIX"):
        if key in os.environ:
            raise RuntimeError(f"Cannot create Git fixtures with inherited {key}")
    if command == "clone":
        return ("clone", "-c", "core.hooksPath=.git/hooks", "-c", "maintenance.auto=false")
    if command != "init":
        raise ValueError(command)
    if root is not None:
        git = Path(root) / ".git"
        if git.exists() or git.is_symlink():
            raise RuntimeError("Fixture already has a Git directory")
    return ("init",)


def configure_fixture(root):
    # Only after a successful non-bare init. Never change a linked worktree or parent config.
    root = Path(root)
    git = root / ".git"
    config = git / "config"
    if git.resolve() != root.resolve() / ".git" or config.is_symlink() or not config.is_file() or (git / "refs/heads/main").exists():
        raise RuntimeError("Expected a new disposable Git repository")
    with config.open("a", encoding="utf-8") as stream:
        stream.write("\n[core]\n\thooksPath = .git/hooks\n[maintenance]\n\tauto = false\n")
