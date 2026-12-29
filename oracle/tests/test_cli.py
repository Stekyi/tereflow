import sys

import pytest

from tereflow_oracle import cli


def test_cli_builds_its_parser(monkeypatch, capsys):
    """main() builds every sub-command parser before it parses, so a stray local import or a typo in any one of
    them breaks every command, including the nightly run. --help reaches that code without needing a database."""
    monkeypatch.setattr(sys, "argv", ["tereflow_oracle", "--help"])
    with pytest.raises(SystemExit) as e:
        cli.main()
    assert e.value.code == 0
    out = capsys.readouterr().out
    for cmd in ("ingest-credit", "product-intel", "intel-io", "intel-gravity", "agent"):
        assert cmd in out


def test_each_new_command_parses_its_flags(monkeypatch):
    for argv in (["agent", "--help"], ["intel-io", "--help"], ["intel-gravity", "--help"], ["product-intel", "--help"]):
        monkeypatch.setattr(sys, "argv", ["tereflow_oracle", *argv])
        with pytest.raises(SystemExit) as e:
            cli.main()
        assert e.value.code == 0
