import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Route, Routes } from 'react-router';
import './styles.css';
import { Layout } from './components/Layout';
import { Lobby } from './pages/Lobby';
import { RoughCut } from './pages/RoughCut';
import { Settings } from './pages/Settings';
import { Director } from './pages/Director';
import { Review } from './pages/Review';
import { Assets } from './pages/Assets';
import { Media } from './pages/Media';
import { Post } from './pages/Post';

const qc = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1 } } });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <BrowserRouter>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<Lobby />} />
            <Route path="p/:id/media" element={<Media />} />
            <Route path="p/:id/roughcut" element={<RoughCut />} />
            <Route path="p/:id/edit/:panel" element={<Post />} />
            <Route path="p/:id/edit" element={<Post />} />
            <Route path="p/:id/director" element={<Director />} />
            <Route path="p/:id/review" element={<Review />} />
            <Route path="p/:id/assets" element={<Assets />} />
            <Route path="assets" element={<Assets />} />
            <Route path="settings" element={<Settings />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
