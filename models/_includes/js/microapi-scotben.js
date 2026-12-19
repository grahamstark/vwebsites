/**
 * The ScotBen page, talking to a microapi server (MicroapiScotben.jl, spec 0.2.0).
 *
 * In place of MicrosimAPIv1's microapi-impl.js, handle_submissions.js and progress-bar.js.
 * Uses, from utils.js: API, summaryHeadline, overallHeadline, setVal, activate_popups and
 * deactivate_popups; and from scotben-params-edit.js: scrapeData and populateForm.
 *
 * The flow:
 *   1. load the base's SimpleParams values and fill the form;
 *   2. on Run: store the form's values as a set (POST .../sets), then ask for a run of the
 *      base against the base plus that set (POST .../runs);
 *   3. poll the run until it succeeds, then fetch the headlines and each output item.
 *
 * Sets and runs are identified by their content, so asking for a run that has been done
 * before returns it at once, finished. On loading, the page asks for the "no change" run
 * (base against base), which is how it shows results straight away.
 *
 * Needs MODEL, EDITION, PAGE and BASE to be defined by the layout.
 */

const ED_URL = [API.replace(/\/$/, ''), 'models', MODEL, 'editions', EDITION].join('/');
const PAGE_URL = ED_URL + '/subsystems/' + PAGE;
const LAST_SET_KEY = 'microapi-' + MODEL + '-' + EDITION + '-last-set';

// output item => format, and the element it's written into (see modal-popups.html)
const OUTPUT_ITEMS = [
    ['children_gl', 'html'], ['hhtype_gl', 'html'], ['ten_gl', 'html'], ['dec_gl', 'html'],
    ['metrs_transitions', 'html'], ['sfc', 'html'], ['detailed_costs', 'html'], ['costs_table', 'html'],
    ['poverty_transitions', 'html'], ['poverty_summary', 'html'], ['inequality_summary', 'html'],
    ['gain_lose_summary', 'html'], ['overall_cost_table', 'html'],
    ['taxable_graph', 'svg'], ['hbai', 'svg'], ['lorenz_curve', 'svg'], ['deciles', 'svg'], ['metrs2', 'svg'] ];

// elements whose ids don't follow the img-/tab- pattern
const OUTPUT_ELEMENT_IDS = { 'gain_lose_summary': 'gain-lose-summary', 'overall_cost_table': 'overall-cost-table' };

var defaults = null;     // the base's values, for marking changed fields
var pollTimer = null;    // the pending poll, if a run is in progress

/**
 * An error from the server, with its problem details (RFC 9457): `problem.errors` lists
 * field errors for a 422.
 */
class ApiError extends Error {
    constructor( status, problem ){
        super( (problem && (problem.detail || problem.title)) || ('HTTP ' + status) );
        this.status = status;
        this.problem = problem || {};
    }
}

/** fetch, throwing an ApiError for anything but a 2xx response. */
async function apiFetch( url, options ){
    const response = await fetch( url, options );
    if( ! response.ok ){
        var problem = null;
        try { problem = await response.json(); } catch(e) { }
        throw new ApiError( response.status, problem );
    }
    return response;
}

async function apiGetJSON( url ){
    return (await apiFetch( url )).json();
}

async function apiPostJSON( url, body ){
    const response = await apiFetch( url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify( body ) });
    return { data: response.status == 204 ? null : await response.json(), response: response };
}

function showMessage( kind, html ){
    $('#progress-indicator').html( "<div class='alert alert-" + kind + "' role='alert'>" + html + "</div>" );
}

function clearMessage(){
    $('#progress-indicator').html( '' );
}

// ------------------------------------------------------------------ field errors

/**
 * The form element for an error's key and index, e.g. taxrates, index 0 => #tax-r-1.
 * Indexes from the server count from 0; the form's rows count from 1.
 */
function errorElement( key, index ){
    const tables = { taxrates: 'tax-r', taxbands: 'tax-b', nirates: 'ni-r', nibands: 'ni-b' };
    if( key in tables ){
        return index === undefined || index === null ?
            $( "[id^='" + tables[key] + "-']" ) : $( '#' + tables[key] + '-' + (index + 1) );
    }
    return $( '#' + key );
}

function clearFieldErrors(){
    $('#mainform .is-invalid').removeClass( 'is-invalid' ).removeAttr( 'title' );
}

/** Mark each field the server rejected, and list the problems. */
function showFieldErrors( errors ){
    clearFieldErrors();
    var items = '';
    for( const e of errors ){
        errorElement( e.key, e.index ).addClass( 'is-invalid' ).attr( 'title', e.message );
        const where = e.key + (e.index === undefined || e.index === null ? '' : ' (row ' + (e.index + 1) + ')');
        items += '<li>' + where + ': ' + e.message + '</li>';
    }
    showMessage( 'danger', 'Please check these values:<ul>' + items + '</ul>' );
}

// ------------------------------------------------------------------ sets and runs

/** Store the form's values as a set. Returns the set's id, or null if they were rejected. */
async function storeFormValues(){
    try {
        const { data } = await apiPostJSON( PAGE_URL + '/sets', { values: scrapeData() } );
        clearFieldErrors();
        localStorage.setItem( LAST_SET_KEY, data.id );
        populateForm( data.values, defaults );   // as normalised by the server
        return data.id;
    } catch( e ){
        if( e instanceof ApiError && e.status == 422 && e.problem.errors ){
            showFieldErrors( e.problem.errors );
            return null;
        }
        throw e;
    }
}

/** A run of the base against the base plus `setId`, or against itself if `setId` is null. */
function runRequest( setId ){
    const reform = { label: 'Your changes', base: BASE };
    if( setId ){
        reform.system = { [PAGE]: setId };
    }
    return { scenarios: [ { label: 'Current law', base: BASE }, reform ] };
}

/** Ask for a run, then show its results, at once if it has been done before. */
async function startRun( setId ){
    if( pollTimer ){
        clearTimeout( pollTimer );
        pollTimer = null;
    }
    const { data } = await apiPostJSON( ED_URL + '/runs', runRequest( setId ));
    await followRun( data );
}

async function followRun( run ){
    if( run.status == 'succeeded' ){
        clearMessage();
        await showResults( run.id );
        activate_popups();
    } else if( run.status == 'failed' || run.status == 'cancelled' ){
        showMessage( 'danger', 'Sorry: the model run ' + run.status + '. ' + (run.error || '') +
            ' Please try different settings, or try again later.' );
        activate_popups();
    } else {
        deactivate_popups();
        showProgress( run );
        pollTimer = setTimeout( async function(){
            try {
                await followRun( await apiGetJSON( ED_URL + '/runs/' + run.id ));
            } catch( e ){
                showMessage( 'danger', 'Lost touch with the model server: ' + e.message );
            }
        }, 2000 );
    }
}

// ------------------------------------------------------------------ progress

const PHASE_MESSAGES = {
    'starting': 'Pre-routines completed; run starting.',
    'do-one-run-start': 'Run starting: starting pre-run routines.',
    'start-pre': 'Run starting: starting pre-run routines.',
    'weights': 'Generating sample weights (may take some time..).',
    'disability_eligibility': 'Calibrating Disability Benefits.',
    'dumping_frames': 'Dumping main results for later analysis.',
    'do-one-run-end': 'End of main calculations.',
    'results-generation': 'Generating output.',
    'completed': 'End of main calculations.' };

function showProgress( run ){
    if( run.status == 'pending' ){
        const n = run.queue_position;
        showMessage( 'info', 'Run is in the job queue waiting to start' +
            (n ? ' (' + n + ' ahead of it).' : '.') );
        return;
    }
    const progress = run.progress || {};
    if( progress.phase == 'run' && progress.threads ){
        var html = '<p>Model Running</p>';
        for( const t of progress.threads ){
            const pct = t.todo > 0 ? Math.trunc( 100 * t.done / t.todo ) : 0;
            html += "<div class='progress'>" +
                (progress.threads.length > 1 ? 'thread: ' + t.thread + ' : ' : '') +
                "<div class='progress-bar bg-success progress-bar-animated progress-bar-striped' role='progressbar' " +
                "aria-valuenow='" + pct + "' style='width: " + pct + "%' aria-valuemin='0' aria-valuemax='100'>" +
                ' completed: ' + pct + '%</div></div><br/>';
        }
        $('#progress-indicator').html( html );
    } else {
        showMessage( 'info', PHASE_MESSAGES[progress.phase] || 'Model running.' );
    }
}

// ------------------------------------------------------------------ results

function outputURL( runId, item, format ){
    return ED_URL + '/runs/' + runId + '/outputs/' + item + '?format=' + format;
}

async function showOutputItem( runId, item, format ){
    const container = document.getElementById(
        OUTPUT_ELEMENT_IDS[item] || ((format == 'svg' ? 'img-' : 'tab-') + item ));
    if( ! container ){
        return;
    }
    const response = await apiFetch( outputURL( runId, item, format ));
    container.innerHTML = await response.text();
    if( format == 'svg' ){
        // the intended sizes are in data- attributes of the surrounding <div>
        for( const attr of ['width', 'height', 'viewbox'] ){
            container.firstElementChild.setAttribute( attr, container.getAttribute( 'data-' + attr ));
        }
    }
}

async function drawHeadlines( runId ){
    const headlines = await (await apiFetch( outputURL( runId, 'headlines', 'json' ))).json();
    $('#headlines-gainers').text( headlines.gainers );
    $('#headlines-losers').text( headlines.losers );
    $('#headlines-nochange').text( headlines.no_change );
    $('#headlines-net-direct').html( overallHeadline(
        'Government Finances Change By:',
        headlines.net_cost.unsigned_num_str, headlines.net_cost.arrow, headlines.net_cost.glclass ));
    const summaries = {
        'headlines-tax': 'tax', 'headlines-benefits': 'benefits',
        'headlines-mean-metrs': 'mean_metrs', 'headlines-median-metrs': 'median_metrs',
        'headlines-pov-headcount': 'pov_headcount', 'headlines-child-poverty': 'child_poverty',
        'headlines-gini': 'gini', 'headlines-palma': 'palma',
        'headlines-mean-income': 'mean_income', 'headlines-median-income': 'median_income' };
    for( const [id, key] of Object.entries( summaries )){
        const h = headlines[key];
        $('#' + id).html( summaryHeadline( h.unsigned_change_str, h.arrow, h.glcolours[0] ));
    }
    // in the pop-ups
    for( const which of ['median', 'mean'] ){
        const m = headlines[which + '_metrs'];
        $('#' + which + '-metrs-pre').html( m.pre_str );
        $('#' + which + '-metrs-post').html( m.post_str );
        $('#' + which + '-metrs-change').html( m.change_str );
    }
}

async function showResults( runId ){
    await drawHeadlines( runId );
    $('#phunpack').attr( 'href', ED_URL + '/runs/' + runId + '/bundle.zip' );
    // only what this run produced: e.g. there are no METR outputs unless the model's
    // settings ask for marginal rates
    const available = new Set();
    for( const o of (await apiGetJSON( ED_URL + '/runs/' + runId + '/outputs' )).items ){
        for( const f of o.formats ){
            available.add( o.item + '/' + f );
        }
    }
    await Promise.all( OUTPUT_ITEMS
        .filter( ([item, format]) => available.has( item + '/' + format ))
        .map( ([item, format]) => showOutputItem( runId, item, format ).catch( e => console.error( item, e ))));
}

// ------------------------------------------------------------------ the buttons

/** Back to the base's values, and the "no change" run. */
async function resetParams(){
    localStorage.removeItem( LAST_SET_KEY );
    clearFieldErrors();
    populateForm( defaults, defaults );
    try {
        await startRun( null );
    } catch( e ){
        showMessage( 'danger', e.message );
    }
}

/** Check and store the form's values, without running. */
async function submitParams(){
    try {
        if( await storeFormValues() ){
            showMessage( 'success', 'Saved.' );
        }
    } catch( e ){
        showMessage( 'danger', e.message );
    }
}

async function submitRun(){
    try {
        const setId = await storeFormValues();
        if( setId ){
            await startRun( setId );
        }
    } catch( e ){
        showMessage( 'danger', e.message );
    }
}

/** Disable the buttons while jQuery validate finds errors in the form. */
function toggleSubmitButtons( hasErrors ){
    for( const [id, on] of [['#submit-1', 'btn-info'], ['#run-1', 'btn-success']] ){
        $(id).prop( 'disabled', hasErrors ).toggleClass( on, ! hasErrors ).toggleClass( 'btn-secondary', hasErrors );
    }
}

// ------------------------------------------------------------------ start

async function initialise(){
    try {
        defaults = (await apiGetJSON( PAGE_URL + '/sets/' + BASE )).values;
        // carry on from the last set stored from this browser, if it's still there
        var setId = localStorage.getItem( LAST_SET_KEY );
        var values = defaults;
        if( setId ){
            try {
                values = (await apiGetJSON( PAGE_URL + '/sets/' + setId )).values;
            } catch( e ){
                setId = null;
            }
        }
        populateForm( values, defaults );
        var validator = $('#mainform').validate({
            highlight: function(){ toggleSubmitButtons( validator.numberOfInvalids() > 0 ); },
            unhighlight: function(){ toggleSubmitButtons( validator.numberOfInvalids() > 0 ); }
        });
        [].slice.call( document.querySelectorAll( '[data-bs-toggle="popover"]' ))
            .map( el => new bootstrap.Popover( el ));
        await startRun( setId );
    } catch( e ){
        showMessage( 'danger', "Can't reach the model server (" + API + '): ' + e.message );
    }
}
