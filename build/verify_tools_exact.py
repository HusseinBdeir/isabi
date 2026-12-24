"""Offline checks of the exact tools lane, using two local bare remotes."""
from pathlib import Path
import os
import subprocess
import sys
import tempfile
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import release_batch as rb
from _fixture_git import fixture_command, configure_fixture


def git(root, *args):
    return subprocess.check_output(["git", *args], cwd=root, text=True).strip()


def setup(root, name):
    repo = root / name
    repo.mkdir()
    remote = root / (name + ".git")
    git(root, *fixture_command("init"), "-q", "--bare", "-b", "main", str(remote))
    git(repo, *fixture_command("clone"), "-q", str(remote), ".")
    git(repo, "config", "user.name", "Fixture")
    git(repo, "config", "user.email", "fixture@example.invalid")
    git(repo, "commit", "-q", "--allow-empty", "-m", f"base {name}")
    git(repo, "push", "-q", "origin", "main")
    base = git(repo, "rev-parse", "HEAD")
    git(repo, "checkout", "-qb", "wt/patch")
    (repo / "build").mkdir()
    (repo / "build/verify_sample.py").write_text("print(1)")
    git(repo, "add", "build")
    git(repo, "commit", "-qm", "check")
    git(repo, "push", "-q", "origin", "wt/patch")
    return repo, base, git(repo, "rev-parse", "HEAD")


def check_isolation(root):
    with patch.dict(os.environ, {"GIT_DIR": str(root)}):
        for cmd in ("init", "clone"):
            try:
                fixture_command(cmd)
            except RuntimeError:
                continue
            raise AssertionError("Unexpected inherited repository")
    fixture = root / "local"
    fixture.mkdir()
    git(fixture, *fixture_command("init", fixture), "-q", "-b", "main")
    configure_fixture(fixture)
    assert git(fixture, "config", "--local", "core.hooksPath") == ".git/hooks"
    assert git(fixture, "config", "--local", "maintenance.auto") == "false"
    try:
        fixture_command("init", fixture)
    except RuntimeError:
        return
    raise AssertionError("Reinitialization was accepted")


def test(root, scenario):
    check_isolation(root)
    app, a, x = setup(root, "isabi-app")
    site, b, y = setup(root, "isabi")
    assert a != b and x != y
    assert git(site, "config", "--local", "core.hooksPath") == ".git/hooks"
    assert git(app, "config", "--local", "maintenance.auto") == "false"
    with patch.object(rb, "ISABI_ROOT", site), patch.object(rb.RL, "ensure_push_guard"), patch.object(rb, "_tools_lane", return_value=None), patch.object(rb, "ship") as ship:
        assert rb.main(["ship", "--summary", "fixture", "--holder", "test", "--app-branch", "wt/patch",
                        "--exact", a, b, x, b]) == 3
        ship.assert_not_called()

    def lane(exact=(a, b, x, y), push=True):
        return rb._tools_lane(site, holder="fixture", app_branch="wt/patch", site_branch="wt/patch",
                              gates=[], push=push, exact=exact, quiet=True)
    with (patch.dict(os.environ, {rb.PREFLIGHT_DIR_ENV: str(root / "wt"), "ISABI_APP_SRC": str(app),
                                  rb.TOOLS_LANE_ENV: "1", rb.RELEASE_LOG_ENV: "off"}),
          patch.object(rb.RL, "read_remote_lock", return_value=("", {})),
          patch.object(rb, "_tools_lane_line_screen", return_value=("", "", [])),
          patch.object(rb, "_tools_lane_tidy", return_value=""),
          patch.object(rb, "_preflights_now", return_value=[]),
          patch.object(rb, "_tools_lane_units", return_value=[]),
          patch.object(rb, "_tools_lane_checks", return_value=("", "")) as checks,
          patch.object(rb, "_log_batch")):
        if scenario == "paired":
            assert lane()[0] == "SHIPPED"
            assert rb._tools_lane_remote_tip(app, "main") == x
            assert rb._tools_lane_remote_tip(site, "main") == y
            return
        if scenario == "partial":
            push = rb._tools_lane_push
            calls = []
            git(site, "checkout", "-q", "main")
            git(site, "commit", "-q", "--allow-empty", "-m", "concurrent change")
            other = git(site, "rev-parse", "HEAD")

            def after_first(wt, tip, **kw):
                calls.append(tip)
                result = push(wt, tip, **kw)
                if tip == x:
                    git(site, "push", "-q", "origin", "main")
                return result

            with patch.object(rb, "_tools_lane_push", side_effect=after_first):
                status, note = lane()
            assert status == "MOVED" and x in note and calls == [x], (status, note, calls)
            assert rb._tools_lane_remote_tip(app, "main") == x
            assert rb._tools_lane_remote_tip(site, "main") == other
            return
        assert lane((a, b, y, x))[0] == "MOVED"
        assert lane((a, "0"*40, x, y))[0] == "MOVED"
        checks.assert_not_called()
        assert lane(push=False)[0] == "PASSED"
        assert rb._tools_lane_remote_tip(app, "main") == a
        with patch.object(rb, "_tools_lane_remote_tip", return_value=""):
            assert lane()[0] == "MOVED"
        def change_branch(*args, **kwargs):
            git(site, "push", "-q", "origin", "HEAD:refs/heads/main")
            return "", ""
        checks.side_effect = change_branch
        assert lane()[0] == "MOVED"
        assert rb._tools_lane_remote_tip(app, "main") == a
        checks.side_effect = None
        assert lane((a, b, x, y))[0] == "MOVED"
        assert rb._tools_lane(site, holder="fixture", app_branch="wt/patch", push=True, exact=(a,y,x,y),
                              quiet=True)[0] == "SHIPPED"
        assert rb._tools_lane_remote_tip(app, "main") == x
    print("PASS exact preflight, wrong tip, wrong base, missing ref, drift during checks and exact push")


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Assertions required")
    for scenario in ("paired", "partial", "single"):
        with tempfile.TemporaryDirectory() as temp:
            test(Path(temp), scenario)
        print("PASS", scenario, flush=True)
