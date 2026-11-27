import React from 'react';
import { Hero } from '../components/Hero';
import { TechMarquee } from '../components/TechMarquee';
import { About } from '../components/About';
import { Experience } from '../components/Experience';
import { Education } from '../components/Education';
import { Skills } from '../components/Skills';
import { Projects } from '../components/Projects';
import { Contact } from '../components/Contact';
import { SEO } from '../components/SEO';

export const Home: React.FC = () => {
  return (
    <div className="bg-page">
      <SEO 
        title="Sonu Thomas — AI Engineer @ HCLTech | Agentic AI, LLMs & Full-Stack Systems"
        description="Sonu Thomas is an AI Engineer at HCLTech and B.Sc. (Hons) Data Science & AI scholar at IIT Guwahati, building production multi-agent AI systems, RAG pipelines, LLM applications, and scalable full-stack architectures."
        url="/"
      />
      <Hero />
      <TechMarquee />
      <About />
      <Experience />
      <Education />
      <Skills />
      <Projects isHomepage={true} />
      <Contact />
    </div>
  );
};
