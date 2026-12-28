"""Deployment verification runs in the workflow's shared verification job."""
from modules import VERIFY_JOB, Checks


class Deploy(Checks):
    """Deployment code has no service or user unit."""
    job = VERIFY_JOB
