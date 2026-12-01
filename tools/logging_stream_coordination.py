"""Redis fenced ownership and exact verified ACK; caller owns durable spool/I/O."""
from contextlib import contextmanager
import hashlib
import json
from pathlib import Path
import threading
import uuid

from logging_stream_spool import canonical,StreamSpoolError

LUA=Path(__file__).with_suffix('.lua').read_text(encoding='utf-8')


class StreamLease:
    def __init__(self,client,description,lease_ms=30000):
        if type(lease_ms) is not int or not 1000<=lease_ms<=900000: raise StreamSpoolError('lease_limit')
        if not description.get('object_key') or not description.get('file_sha256'): raise StreamSpoolError('lease_unprepared')
        self.client,self.description,self.lease_ms=client,description,lease_ms
        self.plan=description['plan']
        self.token=str(uuid.uuid4())
        self.fence=0
        self.proof=''
        self.state='new'
        self.registration=canonical({key:description[key] for key in ('plan','object_key','file_sha256')})

    def _call(self,action):
        batch,group=self.plan['batch_id'],self.plan['group']
        result=self.client.eval(LUA,3,'log:{match}:stream','log:{match}:batch:'+batch,'log:{match}:members:'+group,
            action,self.token,self.fence,self.lease_ms,group,batch,self.registration if action in ('claim','completion') else '',self.proof)
        return [value.decode('utf-8') if isinstance(value,bytes) else value for value in result]

    def claim(self):
        if self.state!='new': raise StreamSpoolError('lease_claim_once')
        self.state='claiming'
        try: result=self._call('claim')
        except Exception:
            self.state='unknown'
            raise
        self.state=result[0]
        self.fence=int(result[1])
        if self.state=='acked': self.ack_count=int(result[2])
        return self.state

    def check(self):
        self._call('check')

    def renew(self):
        self._call('renew')

    def verify(self,result):
        required={'object_key','file_sha256','row_count','member_sha256','manifest_sha256'}
        if result.get('status')!='verified' or result.get('batch_id')!=self.plan['batch_id'] or not required<=set(result):
            raise StreamSpoolError('lease_proof')
        self.proof=canonical({key:result[key] for key in required})
        self._call('verify')

    def ack(self):
        result=self._call('ack')
        return dict(status=result[0],ack_count=int(result[1]))

    def completion(self):
        result=self._call('completion')
        evidence=json.loads(result[3])
        return dict(evidence,version=1,status='acked',batch_id=self.plan['batch_id'],fence=int(result[1]),
                    ack_count=int(result[2]),acked_at_ms=int(result[4]),
                    registration_sha256=hashlib.sha256(self.registration.encode('utf-8')).hexdigest())

    @contextmanager
    def heartbeat(self):
        if self.state!='leased': raise StreamSpoolError('lease_not_claimed')
        stopped=threading.Event()
        failures=[]
        def renew():
            try:
                while not stopped.wait(self.lease_ms/3000): self.renew()
            except Exception as error: failures.append(error)
        thread=threading.Thread(target=renew,daemon=True)
        thread.start()
        def guard():
            if failures: raise StreamSpoolError('stream_heartbeat_failed') from failures[0]
            self.check()
        try: yield guard
        finally:
            stopped.set()
            thread.join(timeout=2)
