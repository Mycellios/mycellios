import base64, copy, json, tempfile, unittest
from pathlib import Path
from unittest.mock import patch, MagicMock
from urllib.error import HTTPError
import publisher as p

def manifest(version='0.3.48', revision='a'*40):
    major, minor, patch_number = map(int, version.split('.'))
    def item(name): return {'fileName':name,'bytes':100,'sha256':'b'*64}
    return {'schema':'mycellios-installer-release/1','version':version,'revision':revision,'tree':'c'*40,'workflowRun':1,'automaticUpdates':False,
            'platforms':[dict(item('Mycellios-Desktop-'+version+'-'+suffix),id=identity,format=fmt,version=version) for identity,(fmt,suffix) in p.IDS.items()],
            'source':item('Mycellios-Desktop-'+version+'-source-'+revision[:8]+'.tar.gz'),
            'android':{'version':version,'versionCode':100000+major*1000000+minor*1000+patch_number,'applicationId':'com.mycellios.android','minSdk':26,'signerSha256':p.SIGNER,'input':item('android-build-input.apk'),'buildReceipt':item('android-build.json')}}

def desktop_package(value, path='config/agent-release.json', tree='e'*40):
    data = json.dumps({'version':value, 'tree':tree}).encode()
    return {'type':'file', 'path':path,
            'encoding':'base64', 'content':base64.encodebytes(data).decode()}

def release(value):
    return {'tag_name':f'desktop-v{value}-windows-preview', 'draft':False, 'prerelease':True,
            'author':{'login':'github-actions[bot]'}, 'assets':[{'name':'installer-release.json', 'state':'uploaded'}]}

def catalogs():
    windows={'id':'windows-x64','version':'0.3.47','operatorMetadata':'retained'}
    linux={'id':'linux-x64','version':'0.3.44'}
    base={'schema':'mycellios-desktop-downloads/1','version':'0.3.47','automaticUpdates':False,'runtimeVersion':'0.2.95','source':{},'packages':[windows,linux]}
    mac=copy.deepcopy(base); mac['packages'].append({'id':'macos-arm64','version':'0.3.9'})
    allmac=copy.deepcopy(mac); allmac['packages'].append({'id':'macos-x64','version':'0.3.9'})
    allmac['fedora']={'id':'fedora-x64','version':'0.3.44'}
    return dict(zip(['catalog.json','catalog-macos.json','catalog-macos-all.json'],[base,mac,allmac]))

class PublisherTests(unittest.TestCase):
    def test_old_main_uses_legacy_metadata_only_on_missing_release_file(self):
        api = 'https://api.github.com/repos/Mycellios/mycellios/contents/'
        legacy = 'src/agent/apps/desktop/package.json'
        missing = HTTPError(api,404,'No split release yet',{},None)
        with patch.object(p,'json_url',side_effect=[missing,desktop_package('0.103.0',legacy,'')]) as read:
            self.assertEqual(p.current_desktop_version(),'0.103.0')
            self.assertEqual([call.args[0] for call in read.call_args_list],
                             [api+'config/agent-release.json?ref=main', api+legacy+'?ref=main'])
        for response, error in [(HTTPError(api,403,'Denied',{},None),HTTPError),
                                (desktop_package('0.103.0',tree='bad'),ValueError),
                                (desktop_package('0.103.0',legacy),ValueError)]:
            with patch.object(p,'json_url',side_effect=[response]) as read, self.assertRaises(error):
                p.current_desktop_version()
            self.assertEqual(read.call_count,1)

    def test_waits_for_the_exact_public_release_without_falling_back(self):
        current = release('0.101.1')
        for unavailable in [
            HTTPError('https://api.github.com',404,'Not found',{},None),
            dict(current,draft=True),
            dict(current,author={'login':'someone-else'}),
            dict(current,assets=[]),
            dict(current,assets=[{'name':'installer-release.json','state':'starter'}]),
        ]:
            with self.subTest(unavailable=unavailable), patch.object(p,'json_url',side_effect=[
                desktop_package('0.101.1'),unavailable
            ]) as read:
                self.assertIsNone(p.current_release())
                self.assertEqual(read.call_count,2)

    def test_lookup_errors_and_substituted_versions_are_not_treated_as_pending_builds(self):
        missing = HTTPError('https://api.github.com',404,'Missing main package',{},None)
        denied = HTTPError('https://api.github.com',403,'Denied',{},None)
        source = desktop_package('0.101.1')
        for responses,error in [
            ([missing,missing],HTTPError), ([source,denied],HTTPError),
            ([dict(source,path='other/package.json')],ValueError),
            ([dict(source,content='!')],ValueError),
            ([desktop_package('0.101.1/other')],ValueError),
            ([desktop_package('0.0101.1')],ValueError),
            ([source,release('0.99.0')],ValueError),
        ]:
            with self.subTest(responses=responses), patch.object(p,'json_url',side_effect=responses):
                with self.assertRaises(error):
                    p.current_release()

    def test_current_release_is_found_even_when_an_older_receipt_comes_first(self):
        api = 'https://api.github.com/repos/Mycellios/mycellios'
        downloads = 'https://github.com/Mycellios/mycellios/releases/download'
        old = manifest('0.99.0', 'd'*40)
        current = manifest('0.101.1')
        responses = {
            api+'/releases?per_page=5': [release(f'0.{n}.0') for n in range(99,94,-1)],
            downloads+'/desktop-v0.99.0-windows-preview/installer-release.json': old,
            api+'/contents/config/agent-release.json?ref=main': desktop_package('0.101.1'),
            api+'/releases/tags/desktop-v0.101.1-windows-preview': release('0.101.1'),
            downloads+'/desktop-v0.101.1-windows-preview/installer-release.json': current,
            api+'/actions/runs/1': {'path':'.github/workflows/installer-release.yml',
                'head_sha':current['revision'], 'head_repository':{'full_name':p.REPO}},
            api+'/actions/runs/1/jobs?per_page=100': {'jobs':[{'name':'publish','conclusion':None}]},
        }
        with tempfile.TemporaryDirectory() as tmp, patch.object(p,'json_url',side_effect=responses.__getitem__) as read:
            config = {'state':tmp,'desktopRoot':tmp,'androidRoot':tmp,'promotionLock':Path(tmp)/'lock'}
            (Path(tmp)/(old['revision']+'.json')).write_text('{}')
            p.once(config)
            read.assert_any_call(api+'/actions/runs/1/jobs?per_page=100')
            self.assertFalse((Path(tmp)/'promotion.json').exists())
            read.reset_mock()
            (Path(tmp)/(current['revision']+'.json')).write_text('{}')
            with patch('builtins.print') as logged:
                p.once(config)
                logged.assert_called_once_with('Installers 0.101.1 already published')
            self.assertEqual(read.call_args.args, (downloads+'/desktop-v0.101.1-windows-preview/installer-release.json',))

    def test_catalog_switch_requires_the_same_product_version_after_staging(self):
        m = manifest()
        candidate = release(m['version'])
        inputs = m['platforms']+[m['source'],m['android']['input'],m['android']['buildReceipt']]
        candidate['assets'].extend({'name':f['fileName'],'size':f['bytes'],'digest':'sha256:'+f['sha256']} for f in inputs)
        previous = {'version':'0.3.47','versionCode':103047,'revision':'d'*40,'tree':'e'*40,'signerSha256':p.SIGNER}
        api = 'https://api.github.com/repos/'+p.REPO
        tag = candidate['tag_name']
        responses = {
            api+'/releases/tags/'+tag:candidate,
            f'https://github.com/{p.REPO}/releases/download/{tag}/installer-release.json':m,
            api+'/actions/runs/1':{'head_sha':m['revision'],'path':'.github/workflows/installer-release.yml',
                                    'head_repository':{'full_name':p.REPO}},
            api+'/actions/runs/1/jobs?per_page=100':{'jobs':[{'name':'publish','conclusion':'success'}]},
            api+'/git/ref/tags/'+tag:{'object':{'type':'commit','sha':m['revision']}},
            api+'/compare/'+m['revision']+'...main':{'status':'ahead'},
            api+'/compare/'+previous['revision']+'...'+m['revision']:{
                'status':'ahead','base_commit':{'commit':{'tree':{'sha':previous['tree']}}}},
        }
        desktop = 'https://www.mycellios.com/public/v1/desktop-downloads'
        pointers = {desktop:'catalog.json', desktop+'?include=macos-arm64':'catalog-macos.json',
                    desktop+'?include=macos-all':'catalog-macos-all.json',
                    'https://www.mycellios.com/downloads/android/latest.json':'latest.json'}
        for recheck in ['0.3.49','0.3.48']:
            with self.subTest(recheck=recheck), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                config = {'state':root/'state','desktopRoot':root,'androidRoot':root,'promotionLock':root/'lock'}
                (root/'releases').mkdir()
                before = {**catalogs(),'latest.json':previous}
                for name,data in before.items():
                    p.atomic_json(root/name,data)
                def lookup(url):
                    return json.loads((root/pointers[url]).read_text()) if url in pointers else responses[url]
                apk = root/'signed.apk'
                apk.write_bytes(b'fixture')
                with (patch.object(p,'current_desktop_version',side_effect=[m['version'],recheck]),
                      patch.object(p,'json_url',side_effect=lookup),
                      patch.object(p,'download',side_effect=lambda url,target,expected: target.write_text('{}')),
                      patch.object(p,'verify_android_web'), patch.object(p,'sign_android',return_value=apk),
                      patch.object(p,'probe_public'), patch('builtins.print')):
                    p.once(config)
                after = {name:json.loads((root/name).read_text()) for name in before}
                receipt = root/'state'/(m['revision']+'.json')
                if recheck != m['version']:
                    self.assertEqual(after,before)
                    self.assertFalse((root/'state'/'promotion.json').exists())
                    self.assertFalse(receipt.exists())
                else:
                    self.assertEqual({c['version'] for c in after.values()},{m['version']})
                    self.assertTrue(json.loads(receipt.read_text())['published'])

    def test_cold_range_is_closed_and_retried_without_weakening_byte_checks(self):
        with tempfile.TemporaryDirectory() as tmp:
            original=Path(tmp)/'installer';original.write_bytes(b'x'*4096)
            def response(status=206, body=b'x'*1024, total=4096):
                r=MagicMock();r.status=status;r.headers={'Content-Range':f'bytes 0-1023/{total}'};r.read.return_value=body;r.__enter__.return_value=r
                return r
            first=response(200);second=response();opener=MagicMock();opener.open.side_effect=[first,second]
            with patch.object(p.urllib.request,'build_opener',return_value=opener),patch.object(p.time,'sleep') as sleep:
                p.probe_public('https://www.mycellios.com/downloads/installer',original)
                first.read.assert_not_called();sleep.assert_called_once_with(1)
            for bad in [response(total=8192),response(body=b'y'*1024),response(body=b'x'*1025)]:
                opener.open.side_effect=[bad]
                with patch.object(p.urllib.request,'build_opener',return_value=opener),patch.object(p.time,'sleep') as sleep:
                    with self.assertRaises(ValueError):p.probe_public('https://www.mycellios.com/downloads/installer',original)
                    sleep.assert_not_called()

    def test_ignored_ranges_have_a_strict_retry_limit_and_never_read_full_installers(self):
        with tempfile.TemporaryDirectory() as tmp:
            original=Path(tmp)/'installer';original.write_bytes(b'x'*4096)
            responses=[]
            for _ in range(3):
                r=MagicMock();r.status=200;r.__enter__.return_value=r;responses.append(r)
            opener=MagicMock();opener.open.side_effect=responses
            with patch.object(p.urllib.request,'build_opener',return_value=opener),patch.object(p.time,'sleep') as sleep:
                with self.assertRaisesRegex(ValueError,'after 3 attempts'):p.probe_public('https://www.mycellios.com/downloads/installer',original)
                self.assertEqual(opener.open.call_count,3);self.assertEqual(sleep.call_count,2)
                for response in responses:response.read.assert_not_called()

    def test_common_source_and_signing_identity_are_required(self):
        self.assertIs(p.validate_manifest(manifest())['automaticUpdates'],False)
        for key,value in [('revision','unknown'),('tree','unknown'),('automaticUpdates',True)]:
            m=manifest();m[key]=value
            with self.assertRaises(ValueError):p.validate_manifest(m)
        for key,value in [('versionCode',3),('signerSha256','f'*64),('applicationId','other.app')]:
            m=manifest();m['android'][key]=value
            with self.assertRaises(ValueError):p.validate_manifest(m)
        m=manifest();m['platforms'].pop()
        with self.assertRaises(ValueError):p.validate_manifest(m)

    def test_catalog_compatibility_and_metadata_are_preserved(self):
        before=catalogs();saved=copy.deepcopy(before);plan=p.catalog_plan(manifest(),before)
        self.assertEqual(before,saved)
        self.assertEqual([len(plan[n]['packages']) for n in plan],[2,3,4])
        self.assertNotIn('fedora',plan['catalog.json'])
        self.assertEqual(plan['catalog-macos-all.json']['fedora']['version'],'0.3.48')
        self.assertEqual(plan['catalog.json']['packages'][0]['operatorMetadata'],'retained')
        self.assertTrue(plan['catalog.json']['packages'][0]['path'].endswith('?sha256='+'b'*64))
        before['catalog.json']['packages'][1]['version']='0.3.49'
        with self.assertRaises(ValueError):p.catalog_plan(manifest(),before)

    def test_installer_traversal_and_receipt_substitution_are_rejected(self):
        for key,value in [('fileName','../../private'),('sha256','unknown'),('bytes',0),('bytes',2_000_000_001),('bytes',True)]:
            m=manifest();m['platforms'][0][key]=value
            with self.assertRaises(ValueError):p.validate_manifest(m)

    def test_interrupted_pointer_promotion_recovers_without_erasing_external_work(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);a=root/'a.json';b=root/'b.json';journal=root/'journal.json'
            a.write_text('{"version":1}');b.write_text('{"version":1}')
            original=p.atomic_json
            def interrupt(target,value):
                if Path(target)==b:raise RuntimeError('synthetic interruption')
                original(target,value)
            with patch.object(p,'atomic_json',side_effect=interrupt):
                with self.assertRaises(RuntimeError):p.promote_pointers(journal,{a:{'version':2},b:{'version':2}})
            self.assertEqual(json.loads(a.read_text())['version'],2)
            p.recover_journal(journal,{str(a),str(b)})
            self.assertEqual(json.loads(b.read_text())['version'],2)
            p.rollback_pointers(journal)
            self.assertEqual(json.loads(a.read_text())['version'],1)
            with patch.object(p,'atomic_json',side_effect=interrupt):
                with self.assertRaises(RuntimeError):p.promote_pointers(journal,{a:{'version':2},b:{'version':2}})
            b.write_text('{"version":3,"external":true}')
            with self.assertRaises(ValueError):p.recover_journal(journal,{str(a),str(b)})
            self.assertTrue(json.loads(b.read_text())['external'])

    def test_signer_mismatch_blocks_apk_publication(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);jar=root/'apksigner.jar';jar.write_bytes(b'synthetic tool')
            keys=root/'keys';keys.mkdir()
            for n in ['release.p12','password']:(keys/n).write_text('synthetic');(keys/n).chmod(0o600)
            stage=root/'stage';stage.mkdir();(stage/'signed').mkdir();(stage/'signed/Mycellios-Android-0.3.48.apk').write_bytes(b'synthetic apk')
            config={'signerJar':str(jar),'signerJarSha256':p.digest(jar),'signingKeys':str(keys),'signerImage':'fixture@sha256:'+'a'*64}
            text='Signer #1 certificate SHA-256 digest: '+'f'*64+'\nVerified using v2 scheme (APK Signature Scheme v2): true\nVerified using v3 scheme (APK Signature Scheme v3): true'
            with patch.object(p.subprocess,'check_output',return_value=text):
                with self.assertRaises(ValueError):p.sign_android(config,stage,manifest()['android'])

    def test_actual_apk_web_must_match_the_current_source_receipt(self):
        with tempfile.TemporaryDirectory() as tmp:
            apk=Path(tmp)/'fixture.apk';m=manifest();data=b'qualified application'
            receipt={'revision':m['revision'],'tree':m['tree'],'version':m['android']['version'],'versionCode':m['android']['versionCode'],'applicationId':'com.mycellios.android','sharedWebFiles':{'index.html':p.hashlib.sha256(data).hexdigest()}}
            def write(body, extra=False):
                with p.zipfile.ZipFile(apk,'w') as z:
                    z.writestr('assets/web/index.html',body);z.writestr('assets/web-files.json','["index.html"]')
                    if extra:z.writestr('assets/web/stale.js','stale source')
            write(data);p.verify_android_web(apk,receipt,m)
            write(b'previous release')
            with self.assertRaises(ValueError):p.verify_android_web(apk,receipt,m)
            write(data,True)
            with self.assertRaises(ValueError):p.verify_android_web(apk,receipt,m)

    def test_private_service_umask_does_not_block_public_installers_or_overwrite_them(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);source=root/'source';source.write_bytes(b'qualified installer')
            releases=root/'releases';releases.mkdir();target=releases/'0.3.48/installer'
            mask=p.os.umask(0o077)
            try:p.public_file(source,target)
            finally:p.os.umask(mask)
            self.assertEqual(target.parent.stat().st_mode&0o777,0o755)
            self.assertEqual(target.read_bytes(),b'qualified installer')
            other=root/'other';other.write_bytes(b'changed installer')
            with self.assertRaises(ValueError):p.public_file(other,target)
            self.assertEqual(target.read_bytes(),b'qualified installer')

    def test_pointer_change_before_admission_is_preserved(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);pointer=root/'latest.json';pointer.write_text('{"version":1}')
            expected={str(pointer):p.digest(pointer)};pointer.write_text('{"version":3}')
            with self.assertRaises(ValueError):p.promote_pointers(root/'journal.json',{pointer:{'version':2}},expected)
            self.assertEqual(json.loads(pointer.read_text())['version'],3)

    def test_cross_mount_copy_is_atomic_and_a_concurrent_file_is_not_clobbered(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);source=root/'source';source.write_bytes(b'qualified bytes')
            parent=root/'public';parent.mkdir();target=parent/'release/installer'
            original=p.os.link;calls=[]
            def cross_mount(a,b):
                calls.append((a,b))
                if len(calls)==1:raise OSError(p.errno.EXDEV,'synthetic distinct mount')
                return original(a,b)
            with patch.object(p.os,'link',side_effect=cross_mount):p.public_file(source,target)
            self.assertEqual(target.read_bytes(),source.read_bytes())
            self.assertEqual(list(target.parent.iterdir()),[target])
            raced=parent/'next/installer'
            def concurrent(a,b):
                raced.write_bytes(b'external publication');raise FileExistsError(p.errno.EEXIST,'synthetic race')
            with patch.object(p.os,'link',side_effect=concurrent):
                with self.assertRaises(FileExistsError):p.public_file(source,raced)
            self.assertEqual(raced.read_bytes(),b'external publication')

if __name__=='__main__':unittest.main()
