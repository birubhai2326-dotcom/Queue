import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { account, api, setAccount } from './api';
import { Book, Doctors, Hospital, Hospitals, Join } from './booking';
import { Platform, RegisterHospital } from './staff';
import { Token, Tokens } from './tokens';
import './styles.css';

function App() {
  const [user, setUser] = useState(account);
  useEffect(() => {
    const update = () => setUser(account());
    addEventListener('account', update);
    return () => removeEventListener('account', update);
  }, []);
  return (
    <BrowserRouter>
      <header>
        <nav>
          <Link className="brand" to="/">Queue</Link>
          <Link to="/tokens">My tokens</Link>
          {user
            ? <button onClick={async () => { await api('/auth/logout', 'POST').catch(() => undefined); setAccount(null); }}>Sign out</button>
            : <Link to="/register-hospital">For hospitals</Link>}
        </nav>
      </header>
      <main>
        <Routes>
          <Route path="/" element={<Hospitals />} />
          <Route path="/hospital/:hospitalId" element={<Hospital />} />
          <Route path="/hospital/:hospitalId/service/:serviceId" element={<Doctors />} />
          <Route path="/book/:hospitalId/:serviceId/:doctorId" element={<Book />} />
          <Route path="/join/:code" element={<Join />} />
          <Route path="/tokens" element={<Tokens />} />
          <Route path="/tokens/:tokenId" element={<Token />} />
          <Route path="/register-hospital" element={<RegisterHospital />} />
          <Route path="/platform" element={<Platform />} />
          <Route path="*" element={<p>Page not found. <Link to="/">Go to the start</Link></p>} />
        </Routes>
      </main>
    </BrowserRouter>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
