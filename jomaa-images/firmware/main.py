"""Run the independently supervised modules in the installed Pico image."""
import image_status
from module_runtime import Runtime


def run():
    Runtime(image_status).run()


if __name__ == "__main__":
    run()
