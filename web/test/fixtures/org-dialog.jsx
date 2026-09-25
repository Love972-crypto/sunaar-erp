import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppButton, AppInput, AppDropdown, PageContainer } from '../../src/components/shared/index.js';
import { FormDrawer } from '../../src/components/ui/FormDrawer.jsx';
import { ConfirmDialog } from '../../src/components/ui/ConfirmDialog.jsx';
import { BulkUploadDialog } from '../../src/components/ui/BulkUploadDialog.jsx';
import '../../src/styles/globals.css';
import '../../src/styles/responsive-system.css';
import '../../src/components/shared/shared.css';
/* The app's own stylesheet stack (main.jsx): org-pages.css was retired in batch 18. */
import '../../src/anvatrix/anvatrix.css';
function Fixture() {
 const [drawer, setDrawer] = useState(false); const [confirm, setConfirm] = useState(false); const [upload, setUpload] = useState(false);
 const [value, setValue] = useState('0007'); const [option, setOption] = useState('one'); const input = useRef(null);
 const [calls, setCalls] = useState(0); const [mode, setMode] = useState('result');
 const onUpload = async () => { setCalls(count => count + 1); if(mode==='void') return; return new Promise((resolve,reject) => { window.orgDialogFixture = { resolve, reject }; }); };
 return <PageContainer><h1>Dialog fixture</h1><p>Synthetic local state only. No API requests.</p>
  <AppButton onClick={() => setDrawer(true)}>Open shared drawer</AppButton><AppButton onClick={() => setUpload(true)}>Open shared upload</AppButton>
  <AppDropdown label="Fixture result mode" value={mode} onChange={setMode} options={[{value:'result',label:'Structured result'},{value:'void',label:'Legacy void return'}]} />
  <output data-testid="calls">{calls}</output>
  <FormDrawer open={drawer} title="Shared fixture drawer" sub="Choose the account role and showroom access. Passwords are never kept in navigation drafts." onClose={() => setDrawer(false)} initialFocusRef={input} footer={<AppButton onClick={() => setConfirm(true)}>Review fixture action</AppButton>}>
   <AppInput ref={input} label="Fixture reference" value={value} onChange={setValue} required />
   <AppDropdown label="Fixture drawer option" value={option} onChange={setOption} options={[{value:'one',label:'Available option'},{value:'two',label:'Unavailable option',disabled:true}]} />
  </FormDrawer>
  <ConfirmDialog open={confirm} title="Shared fixture confirmation" message="No business action is performed." onCancel={() => setConfirm(false)} onConfirm={() => setConfirm(false)} />
  <BulkUploadDialog open={upload} title="Shared fixture upload" onClose={() => setUpload(false)} onDownloadTemplate={() => Promise.reject(new Error('Synthetic template failure'))} onUpload={onUpload} acceptedColumns={['Fixture column']} />
 </PageContainer>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
