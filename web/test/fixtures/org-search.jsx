import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppSearchBar } from '../../src/components/shared/AppSearchBar.jsx';
import { AppButton } from '../../src/components/shared/AppButton.jsx';
import { PageContainer } from '../../src/components/shared/PageContainer.jsx';
import '../../src/styles/globals.css';
import '../../src/styles/responsive-system.css';
import '../../src/components/shared/shared.css';
/* The app's own stylesheet stack (main.jsx): the search bar CSS moved to anvatrix/search-bar-bridge.css in batch 18. */
import '../../src/anvatrix/anvatrix.css';
function Fixture() {
 const [value,setValue]=useState('');const [legacy,setLegacy]=useState('');const [disabled,setDisabled]=useState(false);const [error,setError]=useState('');
 const [stats,setStats]=useState({changes:0,ownSubmit:0,nativeSubmit:0,legacySubmit:0,escape:0});
 const increment=key=>setStats(current=>({...current,[key]:current[key]+1}));
 useEffect(()=>{window.searchFixture={disable:()=>setDisabled(true),enable:()=>setDisabled(false),error:()=>setError('Use at most 100 characters.'),clearError:()=>setError('')};},[]);
 return <PageContainer><h1>Shared search fixture</h1><p>Synthetic local state only. No API requests.</p>
  <div onKeyDown={event=>{if(event.key==='Escape')increment('escape');}}>
   <form data-testid="labelled-form" noValidate onSubmit={event=>{event.preventDefault();increment('nativeSubmit');}}>
    <AppSearchBar id="fixture-applied-search" label="Applied search" value={value} onChange={next=>{setValue(next);increment('changes');}} onSubmit={()=>increment('ownSubmit')} disabled={disabled} error={error} maxLength={100} />
   </form>
   <form data-testid="legacy-form" onSubmit={event=>{event.preventDefault();increment('legacySubmit');}}>
    <AppSearchBar value={legacy} onChange={setLegacy} placeholder="Legacy placeholder" ariaLabel="Legacy search" width="100%" />
   </form>
  </div>
  <AppButton onClick={()=>setDisabled(current=>!current)}>{disabled?'Enable search':'Disable search'}</AppButton>
  <output data-testid="search-state">{JSON.stringify({value,legacy,disabled,...stats})}</output>
 </PageContainer>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);
