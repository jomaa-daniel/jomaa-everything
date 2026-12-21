"""Independent task lifecycles and bounded inter-core message transport."""
import ast
import asyncio
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parents[1]
async def sleep_ms(value): await asyncio.sleep(value / 1000)
asyncio.sleep_ms = sleep_ms


class FirmwareSyntaxTests(unittest.TestCase):
    def test_micropython_list_literals(self):
        for source in (HERE / "firmware").glob("*.py"):
            with self.subTest(source=source.name):
                for node in ast.walk(ast.parse(source.read_text())):
                    if isinstance(node, ast.List) and isinstance(node.ctx, ast.Load):
                        self.assertFalse(any(isinstance(item, ast.Starred) for item in node.elts),
                                         f"MicroPython rejects list unpacking on line {node.lineno}")


class ModuleRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        previous = Path.cwd()
        os.chdir(self.root)
        self.addCleanup(os.chdir, previous)
        self.boot = SimpleNamespace(file=lambda name: str(self.root / name), root_file=lambda name: str(self.root / name), valid_name=lambda name: "/" not in name and not name.startswith("."))
        module_spec = importlib.util.spec_from_file_location('module_runtime_test', HERE / 'firmware/module_runtime.py')
        self.code = importlib.util.module_from_spec(module_spec)
        with patch.dict(sys.modules, {'image_boot': self.boot}): module_spec.loader.exec_module(self.code)
        self.code.os = SimpleNamespace(urandom=os.urandom, rename=os.rename, mkdir=os.mkdir, stat=os.stat, sync=lambda:None)
        self.code.time = SimpleNamespace(ticks_ms=lambda: int(time.monotonic()*1000), ticks_add=lambda a,b:a+b,
            ticks_diff=lambda a,b:a-b, sleep_ms=lambda value: time.sleep(value/1000))
        catalog = {name:{'entry':name+'.py', 'resources':[]} for name in ['alpha','beta','wifi']}
        settings = {'catalog':catalog,'maxPendingRequests':4,'maxErrorCharacters':240,'maxModuleDataBytes':512,'maxMessageBytes':12288,
            'retrySeconds':0.01,'retryMaxSeconds':0.02,'pollMilliseconds':1,'reportMilliseconds':10,'activationMilliseconds':100,'workerStackBytes':0,'dataDirectory':'module_data'}
        self.write('module_settings.json', settings)
        self.write('modules.json', {'modules':{name:{'version':'0'*64,'directory':None,'enabled':True,'revision':0,
            'config':{'value':1,'retrySeconds':0.01,'retryMaxSeconds':0.02}} for name in catalog}})
        self.write('device_config.json', {'wifi_transport':'native'})
        wiring = {'sensor':{'enabled':False},'fan':{'enabled':False}}
        self.status = SimpleNamespace(image={'installId':'a'*32,'features':list(catalog)},boot_id='b'*32,
            unique_id='c'*16, saved_wiring={'revision':0,'wiring':wiring},latest=lambda name:{},
            hardware=lambda:{'pwm':None,'sensor':None},wiring=lambda:wiring)
        self.status.bind = lambda runtime: setattr(self.status,'runtime',runtime)
        self.runtime = self.code.Runtime(self.status)
        self.runtime.firmware='jomaa-pico-health/test'
        self.runtime.ip='192.0.2.1'
        for name in ['alpha','beta']:
            (self.root/(name+'.py')).write_text('import asyncio\nasync def run(context):\n while True:\n  count=context.runtime.counters.get(context.name,0)+1\n  context.runtime.counters[context.name]=count\n  context.ready({"count":count,"value":context.config["value"]})\n  await asyncio.sleep_ms(1)\n')
        self.runtime.start()
        self.addCleanup(self.stop)

    def write(self, name, value): (self.root/name).write_text(json.dumps(value))

    def stop(self):
        self.runtime.running=False
        deadline=time.monotonic()+2
        while not self.runtime.finished and time.monotonic()<deadline: time.sleep(0.001)
        self.assertTrue(self.runtime.finished)

    def pump(self):
        request=self.runtime.next_request()
        if request is None: return
        if request['action']=='modules/report': response={'commands':[],'manifest':None}
        elif request['action']=='configuration/report': response=self.status.saved_wiring
        else: response={'ok':True}
        self.runtime.answer(request,response)

    def wait(self, predicate):
        deadline=time.monotonic()+2
        while time.monotonic()<deadline:
            self.pump()
            if predicate(): return
            time.sleep(0.001)
        self.fail('Module state did not arrive')

    def test_configure_and_restart_change_only_the_target_task(self):
        self.wait(lambda: all(self.runtime.contexts.get(name) is not None and self.runtime.contexts[name].started for name in ['alpha','beta']))
        alpha,beta=self.runtime.contexts['alpha'],self.runtime.contexts['beta']
        self.runtime.accept_commands([{'module':'alpha','action':'configure','revision':1,'config':{'value':7,'retrySeconds':0.01,'retryMaxSeconds':0.02}}])
        self.wait(lambda:self.runtime.processed_commands.get('alpha')==1 and self.runtime.contexts['alpha'].started)
        self.assertNotEqual(alpha.instance,self.runtime.contexts['alpha'].instance)
        self.assertIs(beta,self.runtime.contexts['beta'])
        self.assertEqual(self.runtime.contexts['alpha'].latest['value'],7)
        self.runtime.accept_commands([{'module':'alpha','action':'restart','revision':2}])
        self.wait(lambda:self.runtime.processed_commands.get('alpha')==2)
        self.assertIs(beta,self.runtime.contexts['beta'])
        self.assertEqual(self.runtime.specs['alpha']['config']['value'],7)

    def test_stop_remove_and_start_leave_peer_tasks_running(self):
        self.wait(lambda:'alpha' in self.runtime.contexts and 'beta' in self.runtime.contexts)
        peer=self.runtime.contexts['beta']
        self.runtime.accept_commands([{'module':'alpha','action':'stop','revision':1}])
        self.wait(lambda:self.runtime.processed_commands.get('alpha')==1)
        self.assertFalse(self.runtime.specs['alpha']['enabled'])
        self.runtime.accept_commands([{'module':'alpha','action':'start','revision':2}])
        self.wait(lambda:self.runtime.processed_commands.get('alpha')==2)
        self.runtime.accept_commands([{'module':'alpha','action':'remove','revision':3}])
        self.wait(lambda:self.runtime.processed_commands.get('alpha')==3)
        self.assertNotIn('alpha',self.runtime.specs)
        self.assertIs(peer,self.runtime.contexts['beta'])
        self.assertTrue(peer.started)

    def test_a_faulty_module_backs_off_without_stopping_its_peer(self):
        self.wait(lambda:all(self.runtime.contexts.get(name) is not None and self.runtime.contexts[name].started for name in ['alpha','beta']))
        peer=self.runtime.contexts['alpha']
        replacement=self.root/'beta.py.new'
        replacement.write_text('async def run(context):\n raise OSError("sensor failed")\n')
        replacement.replace(self.root/'beta.py')
        self.runtime.accept_commands([{'module':'beta','action':'restart','revision':1}])
        self.wait(lambda:self.runtime.processed_commands.get('beta')==1 and self.runtime.contexts['beta'].phase=='backoff')
        self.assertIn('sensor failed',self.runtime.contexts['beta'].error)
        count=self.runtime.counters.get('alpha',0)
        self.wait(lambda:self.runtime.counters['alpha']>count+5)
        self.assertIs(peer,self.runtime.contexts['alpha'])

    def test_message_size_matches_serialized_bytes_for_each_report(self):
        for value in ({"values": ["é", "x" * 5000, 123, None]}, {"ok": True}):
            self.assertEqual(self.code.json_size(value), len(json.dumps(value).encode()))
        with self.assertRaisesRegex(ValueError, "non-finite"):
            self.code.json_size({"values": [float("nan")]})

    def test_message_queue_is_bounded_and_cancelled_requests_are_discarded(self):
        self.wait(lambda:'alpha' in self.runtime.contexts)
        requests=[]
        while True:
            try: requests.append(self.runtime.enqueue('test',{},'test'))
            except OSError: break
        self.assertLessEqual(len(requests),self.runtime.settings['maxPendingRequests'])
        for request in requests:self.runtime.cancel_request(request)
        while self.runtime.next_request() is not None:pass
        self.assertEqual(self.runtime.enqueue('test',{},'test')['module'],'test')

    def test_module_state_cannot_grow_past_its_budget(self):
        self.wait(lambda:'alpha' in self.runtime.contexts)
        context=self.runtime.contexts['alpha']
        with self.assertRaisesRegex(ValueError,'size limit'):
            context.ready({'data':'x'*(self.runtime.settings['maxModuleDataBytes']+1)})
