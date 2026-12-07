"""Stdlib-only client for the Content Studio agent API. Output is compact on purpose: an LLM reads it."""
from .client import ContentStudio, AgentError, DEFAULT_URL, REQUIRED_ENV, parse_env_file, trim
from .format import render, summarize

__all__ = ["ContentStudio", "AgentError", "DEFAULT_URL", "REQUIRED_ENV", "parse_env_file", "trim", "render", "summarize"]
__version__ = "0.1.0"
